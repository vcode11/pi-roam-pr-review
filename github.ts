// Reads a GitHub pull request on the machine where the agents work: its metadata with `gh`, its diff with `git` in a
// checkout of the repository (any size, at pinned commits), or with `gh` when the folder is no such checkout. Runs
// programs directly, never a shell, through the `Run` it is given.

import { type FileDiff, parseDiff } from "./diff.ts";

/** What a program answered: its exit code, stdout (cut at the run's bound: `cut`) and the start of its stderr. */
export type RunOutput = {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
	readonly cut: boolean;
};

/** Runs `argv` in the folder the agents work in, stdout kept to `limit` characters, for at most `timeoutMs`. */
export type Run = (
	argv: readonly string[],
	options: { readonly limit: number; readonly timeoutMs: number },
) => Promise<RunOutput>;

/** A pull request at pinned commits. */
export type PullRequest = {
	readonly repo: string;
	readonly number: number;
	readonly title: string;
	readonly url: string;
	readonly author: string;
	readonly body: string;
	readonly draft: boolean;
	readonly baseRef: string;
	readonly headRef: string;
	readonly baseSha: string;
	readonly headSha: string;
	/** The commit the diff starts from: where the head left the base branch, as GitHub's own diff. */
	readonly mergeBase: string;
};

/** A pull request read: its metadata, its files, its root `.gitattributes` at the head, and where the diff came from. */
export type PullRequestRead = {
	readonly pr: PullRequest;
	readonly files: readonly FileDiff[];
	readonly attributes: string;
	readonly source: "git" | "github";
};

/** A PR named by a URL (`https://github.com/o/r/pull/12`), `o/r#12`, or a number in the folder's repository. */
export function parsePullRequestRef(ref: string): { readonly repo: string | undefined; readonly number: number } {
	const trimmed = ref.trim();
	const url = /^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/.exec(trimmed);
	if (url) return { repo: url[1], number: Number(url[2]) };
	const short = /^([^/\s#]+\/[^/\s#]+)#(\d+)$/.exec(trimmed);
	if (short) return { repo: short[1], number: Number(short[2]) };
	const number = /^#?(\d+)$/.exec(trimmed);
	if (number) return { repo: undefined, number: Number(number[1]) };
	throw new Error(`Not a pull request: "${ref}". Give its URL, owner/repo#number, or its number.`);
}

const DIFF_MAX = 64 * 1024 * 1024;
const SMALL = 1024 * 1024;
const QUICK_MS = 30_000;
const FETCH_MS = 180_000;
const SHA = /^[0-9a-f]{40,64}$/;

const PR_FIELDS = "number,title,url,author,body,isDraft,baseRefName,headRefName,baseRefOid,headRefOid,changedFiles";

/** Reads pull request `ref` through `run`. */
export async function readPullRequest(run: Run, ref: string): Promise<PullRequestRead> {
	const { repo, number } = parsePullRequestRef(ref);
	const view = await must(
		run,
		["gh", "pr", "view", String(number), ...(repo ? ["--repo", repo] : []), "--json", PR_FIELDS],
		SMALL,
		QUICK_MS,
	);
	const meta = JSON.parse(view.stdout) as GhPullRequest;
	const prRepo = repo ?? repoOfUrl(meta.url);
	const base = {
		repo: prRepo,
		number: meta.number,
		title: meta.title,
		url: meta.url,
		author: meta.author?.login ?? "",
		body: meta.body ?? "",
		draft: meta.isDraft,
		baseRef: meta.baseRefName,
		headRef: meta.headRefName,
		baseSha: meta.baseRefOid,
		headSha: meta.headRefOid,
	};
	if (!SHA.test(base.baseSha) || !SHA.test(base.headSha))
		throw new Error("gh answered no base or head commit for the PR.");
	if (await isCheckoutOf(run, prRepo)) {
		const read = await readWithGit(run, base);
		if (read !== undefined) return read;
	}
	return readWithGitHub(run, base, meta.changedFiles);
}

type GhPullRequest = {
	changedFiles: number;
	number: number;
	title: string;
	url: string;
	author?: { login?: string };
	body?: string;
	isDraft: boolean;
	baseRefName: string;
	headRefName: string;
	baseRefOid: string;
	headRefOid: string;
};

function repoOfUrl(url: string): string {
	const m = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url);
	if (!m) throw new Error(`gh answered a PR URL that is not GitHub's: ${url}`);
	return m[1]!;
}

/** Whether the folder is in a checkout whose `origin` is repository `repo`. */
async function isCheckoutOf(run: Run, repo: string): Promise<boolean> {
	const remote = await run(["git", "remote", "get-url", "origin"], { limit: 4096, timeoutMs: QUICK_MS });
	if (remote.exitCode !== 0) return false;
	const m = /github\.com[:/]([^/]+\/[^/\s]+?)(\.git)?\s*$/.exec(remote.stdout);
	return m !== undefined && m !== null && m[1]!.toLowerCase() === repo.toLowerCase();
}

type Base = Omit<PullRequest, "mergeBase">;

/** The diff from a local checkout; none when the commits cannot be fetched there. */
async function readWithGit(run: Run, pr: Base): Promise<PullRequestRead | undefined> {
	const git = (args: readonly string[], limit = SMALL, timeoutMs = QUICK_MS) =>
		run(
			[
				"git",
				"-c",
				"core.fsmonitor=false",
				"-c",
				"core.quotepath=false",
				"-c",
				"diff.noprefix=false",
				"-c",
				"diff.mnemonicprefix=false",
				"--no-optional-locks",
				...args,
			],
			{ limit, timeoutMs },
		);
	const has = async (sha: string) => (await git(["cat-file", "-e", `${sha}^{commit}`])).exitCode === 0;
	if (!(await has(pr.headSha)))
		await git(["fetch", "--no-tags", "--quiet", "origin", `pull/${pr.number}/head`], SMALL, FETCH_MS);
	if (!(await has(pr.baseSha))) await git(["fetch", "--no-tags", "--quiet", "origin", pr.baseRef], SMALL, FETCH_MS);
	if (!(await has(pr.headSha)) || !(await has(pr.baseSha))) return undefined;
	const mergeBase = (await git(["merge-base", pr.baseSha, pr.headSha])).stdout.trim();
	if (!SHA.test(mergeBase)) return undefined;
	const diff = await git(
		["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", mergeBase, pr.headSha],
		DIFF_MAX,
		FETCH_MS,
	);
	if (diff.exitCode !== 0) throw new Error(`git diff failed: ${diff.stderr.trim()}`);
	if (diff.cut) throw new Error("The PR's diff is larger than 64 MiB.");
	const attributes = await git(["show", `${pr.headSha}:.gitattributes`]);
	return {
		pr: { ...pr, mergeBase },
		files: parseDiff(diff.stdout),
		attributes: attributes.exitCode === 0 ? attributes.stdout : "",
		source: "git",
	};
}

/** The diff from GitHub, with GitHub's limits on its size. */
async function readWithGitHub(run: Run, pr: Base, expectedFiles: number): Promise<PullRequestRead> {
	if (!Number.isInteger(expectedFiles) || expectedFiles > 3000)
		throw new Error("GitHub's files API is limited to 3000 files. Use a checkout for this PR.");
	const compare = await must(
		run,
		["gh", "api", `repos/${pr.repo}/compare/${pr.baseSha}...${pr.headSha}`, "--jq", ".merge_base_commit.sha"],
		SMALL,
		QUICK_MS,
	);
	const mergeBase = compare.stdout.trim();
	if (!SHA.test(mergeBase)) throw new Error("GitHub answered no merge base for the PR.");
	const files: FileDiff[] = [];
	for (let page = 1; files.length < expectedFiles; page++) {
		const response = await must(
			run,
			["gh", "api", `repos/${pr.repo}/pulls/${pr.number}/files?per_page=100&page=${page}`],
			DIFF_MAX,
			FETCH_MS,
		);
		const entries = JSON.parse(response.stdout) as GitHubFile[];
		if (entries.length === 0)
			throw new Error("GitHub returned an incomplete file list. Try again or use a checkout.");
		files.push(...entries.map(githubFile));
	}
	const current = JSON.parse(
		(
			await must(
				run,
				["gh", "pr", "view", String(pr.number), "--repo", pr.repo, "--json", PR_FIELDS],
				SMALL,
				QUICK_MS,
			)
		).stdout,
	) as GhPullRequest;
	if (
		current.headRefOid !== pr.headSha ||
		current.baseRefOid !== pr.baseSha ||
		files.length !== expectedFiles ||
		current.changedFiles !== expectedFiles
	)
		throw new Error("The PR changed while it was read. Open it again.");
	const attributes = await run(
		[
			"gh",
			"api",
			`repos/${pr.repo}/contents/.gitattributes?ref=${pr.headSha}`,
			"-H",
			"Accept: application/vnd.github.raw",
		],
		{ limit: SMALL, timeoutMs: QUICK_MS },
	);
	return {
		pr: { ...pr, mergeBase },
		files,
		attributes: attributes.exitCode === 0 ? attributes.stdout : "",
		source: "github",
	};
}

type GitHubFile = {
	filename: string;
	previous_filename?: string;
	status: string;
	additions: number;
	deletions: number;
	patch?: string;
};

function githubFile(file: GitHubFile): FileDiff {
	const status =
		file.status === "removed"
			? "deleted"
			: file.status === "added" || file.status === "renamed" || file.status === "copied"
				? file.status
				: "modified";
	const old = file.previous_filename ?? file.filename;
	const patch = `diff --git ${JSON.stringify(`a/${old}`)} ${JSON.stringify(`b/${file.filename}`)}\n--- ${status === "added" ? "/dev/null" : JSON.stringify(`a/${old}`)}\n+++ ${status === "deleted" ? "/dev/null" : JSON.stringify(`b/${file.filename}`)}\n${file.patch ?? ""}\n`;
	const parsed = parseDiff(patch)[0]!;
	return {
		...parsed,
		path: file.filename,
		previous: file.previous_filename,
		status,
		additions: file.additions,
		deletions: file.deletions,
		patchCut: file.patch === undefined || parsed.additions !== file.additions || parsed.deletions !== file.deletions,
	};
}

async function must(run: Run, argv: readonly string[], limit: number, timeoutMs: number): Promise<RunOutput> {
	const out = await run(argv, { limit, timeoutMs });
	if (out.cut) throw new Error(`${argv.slice(0, 3).join(" ")} exceeded the output limit.`);
	if (out.exitCode !== 0) {
		const words = out.stderr.trim() || `exit code ${out.exitCode}`;
		throw new Error(`${argv.slice(0, 3).join(" ")} failed: ${words}`);
	}
	return out;
}
