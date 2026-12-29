// Reads a GitHub pull request on the machine where the agents work: its metadata with `gh`, its diff with `git` in a
// checkout of the repository (any size, at pinned commits), or with `gh` when the folder is no such checkout. Runs
// programs directly, never a shell, through the `Run` it is given.

import { type RepoFiles, readRepoFiles } from "./config.ts";
import { FILES_MAX } from "./contract.ts";
import { type FileDiff, parseDiff } from "./diff.ts";

/** GitHub's files API lists at most this many files of a PR. */
const GITHUB_FILES_MAX = 3000;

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

/** A pull request read: its metadata, its files, its root `.gitattributes` and `.pi/` files at the merge base, and where the diff came from. */
export type PullRequestRead = {
	readonly pr: PullRequest;
	readonly files: readonly FileDiff[];
	readonly attributes: string;
	readonly source: "git" | "github";
	/** Why the diff came from GitHub though a checkout was looked for, and other things the agent should know. */
	readonly notes: readonly string[];
	/** The repository's review files at the head (`config.ts`). */
	readonly repo?: RepoFiles;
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

/** Reads pull request `ref` through `run`; `onMeta` hears the PR's metadata as soon as gh answers it. */
export async function readPullRequest(
	run: Run,
	ref: string,
	onMeta?: (pr: Omit<PullRequest, "mergeBase">) => Promise<void>,
): Promise<PullRequestRead> {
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
	await onMeta?.(base);
	const git = await hardenedGit(run);
	const remote = await remoteOf(git, prRepo);
	let why = `The folder is no checkout with a remote for ${prRepo}: GitHub's files API was used.`;
	if (remote !== undefined) {
		const read = await readWithGit(git, remote, base);
		if (typeof read !== "string") return read;
		why = `Git in the checkout failed (${read}): GitHub's files API was used.`;
	}
	const read = await readWithGitHub(run, base, meta.changedFiles);
	return { ...read, notes: [why, ...read.notes] };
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

/** The remote of the folder's checkout that is repository `repo` on GitHub (a fork's `upstream` too); none: no checkout. */
async function remoteOf(git: Git, repo: string): Promise<string | undefined> {
	const remotes = await git(["remote", "-v"]);
	if (remotes.exitCode !== 0) return undefined;
	for (const line of remotes.stdout.split("\n")) {
		const m = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
		const url = m === null ? null : /(?:^|[@/])github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(m[2]!);
		if (url !== null && url[1]!.toLowerCase() === repo.toLowerCase()) return m![1];
	}
	return undefined;
}

type Base = Omit<PullRequest, "mergeBase">;

type Git = (args: readonly string[], limit?: number, timeoutMs?: number) => Promise<RunOutput>;

/**
 * Options every git command runs with: no optional locks, literal pathspecs, no pager, colour, external diff or fsmonitor,
 * fixed path prefixes, no interactive credential prompt. As Pi Roam's `plugins/git/git-run.ts`.
 */
const GIT_OPTIONS = [
	"--no-optional-locks",
	"--literal-pathspecs",
	"-c",
	"core.fsmonitor=false",
	"-c",
	"core.quotepath=false",
	"-c",
	"core.pager=cat",
	"-c",
	"diff.external=",
	"-c",
	"diff.noprefix=false",
	"-c",
	"diff.mnemonicprefix=false",
	"-c",
	"diff.relative=false",
	"-c",
	"color.ui=false",
	"-c",
	"credential.interactive=false",
];

/** Git in the folder, hardened (`GIT_OPTIONS`), with every filter driver the configuration names turned off. */
async function hardenedGit(run: Run): Promise<Git> {
	const raw = (args: readonly string[], limit = SMALL, timeoutMs = QUICK_MS) =>
		run(["git", ...GIT_OPTIONS, ...args], { limit, timeoutMs });
	const config = await raw(["config", "--name-only", "--get-regexp", "^filter\\."], 64 * 1024);
	const drivers = new Set<string>();
	for (const line of config.stdout.split("\n")) {
		const name = /^filter\.(.+)\.[^.]+$/.exec(line.trim())?.[1];
		if (name !== undefined) drivers.add(name);
	}
	const filters = [...drivers].flatMap((name) => [
		"-c",
		`filter.${name}.clean=`,
		"-c",
		`filter.${name}.smudge=`,
		"-c",
		`filter.${name}.process=`,
		"-c",
		`filter.${name}.required=false`,
	]);
	return (args, limit, timeoutMs) => raw([...filters, ...args], limit, timeoutMs);
}

/** The diff from a checkout with remote `remote` for the PR's repository; why not, when the commits can't be read. */
async function readWithGit(git: Git, remote: string, pr: Base): Promise<PullRequestRead | string> {
	const has = async (sha: string) => (await git(["cat-file", "-e", `${sha}^{commit}`])).exitCode === 0;
	const fetch = (refspec: string) => git(["fetch", "--no-tags", "--quiet", "--", remote, refspec], SMALL, FETCH_MS);
	let failure = "";
	const fetchUntil = async (sha: string, refspecs: readonly string[]) => {
		for (const refspec of refspecs) {
			if (await has(sha)) return true;
			const out = await fetch(refspec);
			if (out.exitCode !== 0) failure = out.stderr.trim().split("\n")[0] ?? "";
		}
		return has(sha);
	};
	if (!(await fetchUntil(pr.headSha, [`refs/pull/${pr.number}/head`, pr.headSha])))
		return `the head commit could not be fetched from ${remote}${failure ? `: ${failure}` : ""}`;
	if (!(await fetchUntil(pr.baseSha, [pr.baseSha, `refs/heads/${pr.baseRef}`])))
		return `the base commit could not be fetched from ${remote}${failure ? `: ${failure}` : ""}`;
	const mergeBase = (await git(["merge-base", pr.baseSha, pr.headSha])).stdout.trim();
	if (!SHA.test(mergeBase)) return "the base and head have no merge base";
	const diff = await git(
		[
			"diff",
			"--no-color",
			"--no-ext-diff",
			"--no-textconv",
			"--no-relative",
			"--src-prefix=a/",
			"--dst-prefix=b/",
			"--submodule=short",
			"--find-renames",
			mergeBase,
			pr.headSha,
		],
		DIFF_MAX,
		FETCH_MS,
	);
	if (diff.exitCode !== 0) throw new Error(`git diff failed: ${diff.stderr.trim()}`);
	if (diff.cut) throw new Error("The PR's diff is larger than 64 MiB.");
	const files = parseDiff(diff.stdout);
	if (files.length > FILES_MAX)
		throw new Error(`The PR changes ${files.length} files; a review holds at most ${FILES_MAX}.`);
	// Read at the merge base, never the head: the PR's author must not choose the rules and guide its review follows.
	const attributes = await git(["show", `${mergeBase}:.gitattributes`]);
	const repo = await readRepoFiles((path) => git(["show", `${mergeBase}:${path}`]));
	return {
		pr: { ...pr, mergeBase },
		files,
		attributes: attributes.exitCode === 0 && !attributes.cut ? attributes.stdout : "",
		source: "git",
		notes: [],
		repo,
	};
}

/** The diff from GitHub, with GitHub's limits on its size. */
async function readWithGitHub(run: Run, pr: Base, expectedFiles: number): Promise<PullRequestRead> {
	if (!Number.isInteger(expectedFiles) || expectedFiles > GITHUB_FILES_MAX)
		throw new Error(
			`The PR changes ${expectedFiles} files; GitHub's files API lists at most ${GITHUB_FILES_MAX}. Open it from a checkout of ${pr.repo} (the folder argument).`,
		);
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
	// Read at the merge base, never the head: the PR's author must not choose the rules and guide its review follows.
	const atBase = (path: string) =>
		run(
			[
				"gh",
				"api",
				`repos/${pr.repo}/contents/${path}?ref=${mergeBase}`,
				"-H",
				"Accept: application/vnd.github.raw",
			],
			{
				limit: SMALL,
				timeoutMs: QUICK_MS,
			},
		);
	const attributes = await atBase(".gitattributes");
	const repo = await readRepoFiles(atBase);
	return {
		pr: { ...pr, mergeBase },
		files,
		attributes: attributes.exitCode === 0 ? attributes.stdout : "",
		source: "github",
		notes: [],
		repo,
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
	const lines = [`diff --git ${gitQuote(`a/${old}`)} ${gitQuote(`b/${file.filename}`)}`];
	if (status === "renamed" || status === "copied") {
		const verb = status === "renamed" ? "rename" : "copy";
		lines.push(`${verb} from ${gitQuote(old)}`, `${verb} to ${gitQuote(file.filename)}`);
	}
	if (file.patch !== undefined && file.patch !== "") {
		lines.push(
			`--- ${status === "added" ? "/dev/null" : gitQuote(`a/${old}`)}`,
			`+++ ${status === "deleted" ? "/dev/null" : gitQuote(`b/${file.filename}`)}`,
			file.patch,
		);
	}
	const parsed = parseDiff(`${lines.join("\n")}\n`)[0]!;
	const changed = file.additions + file.deletions > 0;
	// GitHub leaves out the patch of a large or binary file and cuts a long one: neither is said, only seen in the counts.
	const cut =
		file.patch === undefined ? changed : parsed.additions !== file.additions || parsed.deletions !== file.deletions;
	return {
		...parsed,
		path: file.filename,
		previous: file.previous_filename,
		status,
		additions: file.additions,
		deletions: file.deletions,
		patchCut: cut,
	};
}

/** `path` as git writes it in a diff's headers (`core.quotepath=false`): quoted with C escapes only when it must be. */
export function gitQuote(path: string): string {
	const named: Record<string, string> = { '"': '\\"', "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r" };
	let body = "";
	let quoted = false;
	for (const c of path) {
		const code = c.charCodeAt(0);
		if (c === '"' || c === "\\" || code < 0x20 || code === 0x7f) {
			quoted = true;
			body += named[c] ?? `\\${code.toString(8).padStart(3, "0")}`;
		} else body += c;
	}
	return quoted ? `"${body}"` : path;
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
