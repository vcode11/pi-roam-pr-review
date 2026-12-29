// Reading a pull request: a checkout diffs at the pinned commits from the merge base; elsewhere GitHub's diff is used.
import assert from "node:assert/strict";
import { it } from "node:test";
import { gitQuote, parsePullRequestRef, type Run, readPullRequest } from "../github.ts";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const MERGE_BASE = "c".repeat(40);
const DIFF = "diff --git a/x.go b/x.go\n--- a/x.go\n+++ b/x.go\n@@ -1 +1 @@\n-a\n+b\n";
const VIEW = JSON.stringify({
	number: 7,
	changedFiles: 1,
	title: "Fix",
	url: "https://github.com/o/r/pull/7",
	author: { login: "ann" },
	body: "Why",
	isDraft: false,
	baseRefName: "main",
	headRefName: "ann/fix",
	baseRefOid: BASE,
	headRefOid: HEAD,
});

function fake(answers: (argv: readonly string[]) => { exitCode?: number; stdout?: string } | undefined): {
	run: Run;
	calls: string[];
} {
	const calls: string[] = [];
	const run: Run = async (argv) => {
		calls.push(argv.join(" "));
		const a = answers(argv) ?? { exitCode: 1 };
		return { exitCode: a.exitCode ?? 0, stdout: a.stdout ?? "", stderr: "", cut: false };
	};
	return { run, calls };
}

it("names a PR by URL, owner/repo#n or number", () => {
	assert.deepEqual(parsePullRequestRef("https://github.com/o/r/pull/12/files"), { repo: "o/r", number: 12 });
	assert.deepEqual(parsePullRequestRef("o/r#12"), { repo: "o/r", number: 12 });
	assert.deepEqual(parsePullRequestRef("#12"), { repo: undefined, number: 12 });
	assert.throws(() => parsePullRequestRef("main"));
});

it("diffs in the checkout from the merge base to the pinned head", async () => {
	const { run, calls } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: VIEW };
		if (s.endsWith("remote -v"))
			return { stdout: "origin\tgit@github.com:o/r.git (fetch)\norigin\tgit@github.com:o/r.git (push)\n" };
		if (s.includes("cat-file -e")) return {};
		if (s.includes("merge-base")) return { stdout: `${MERGE_BASE}\n` };
		if (s.includes(" diff ")) return { stdout: DIFF };
		if (s.includes(":.gitattributes")) return { stdout: "*.gen linguist-generated\n" };
		return undefined;
	});
	const read = await readPullRequest(run, "https://github.com/o/r/pull/7");
	assert.equal(read.source, "git");
	assert.equal(read.pr.mergeBase, MERGE_BASE);
	assert.equal(read.pr.headSha, HEAD);
	assert.equal(read.files[0]!.path, "x.go");
	assert.equal(read.attributes, "*.gen linguist-generated\n");
	assert.ok(
		calls.some((c) =>
			c.includes(
				`diff --no-color --no-ext-diff --no-textconv --no-relative --src-prefix=a/ --dst-prefix=b/ --submodule=short --find-renames ${MERGE_BASE} ${HEAD}`,
			),
		),
	);
	assert.ok(!calls.some((c) => c.includes("fetch")));
});

it("uses GitHub's diff outside a checkout of the PR's repository", async () => {
	const { run } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: VIEW };
		if (s.endsWith("remote -v")) return { stdout: "origin\thttps://github.com/other/repo (fetch)\n" };
		if (s.includes("/compare/")) return { stdout: `${MERGE_BASE}\n` };
		if (s.includes("/pulls/7/files?"))
			return {
				stdout: JSON.stringify([
					{ filename: "x.go", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b" },
				]),
			};
		return undefined;
	});
	const read = await readPullRequest(run, "o/r#7");
	assert.equal(read.source, "github");
	assert.equal(read.pr.mergeBase, MERGE_BASE);
	assert.equal(read.files.length, 1);
	assert.equal(read.attributes, "");
	assert.match(read.notes[0]!, /no checkout with a remote for o\/r/);
});

it("refuses a GitHub file list read across a head change", async () => {
	let views = 0;
	const { run } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: ++views === 1 ? VIEW : VIEW.replace(HEAD, "d".repeat(40)) };
		if (s.includes("/compare/")) return { stdout: MERGE_BASE };
		if (s.includes("/files?"))
			return {
				stdout: JSON.stringify([
					{ filename: "x.go", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b" },
				]),
			};
		return undefined;
	});
	await assert.rejects(() => readPullRequest(run, "o/r#7"), /changed while/);
});

it("keeps missing and truncated GitHub patches marked incomplete without calling them binary", async () => {
	const { run } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: VIEW };
		if (s.includes("/compare/")) return { stdout: MERGE_BASE };
		if (s.includes("/files?"))
			return { stdout: JSON.stringify([{ filename: "x.go", status: "modified", additions: 10000, deletions: 1 }]) };
		return undefined;
	});
	const read = await readPullRequest(run, "o/r#7");
	assert.equal(read.files[0]!.patchCut, true);
	assert.equal(read.files[0]!.binary, false);
});

it("rejects cut command output instead of storing an incomplete snapshot", async () => {
	const run: Run = async () => ({ exitCode: 0, stdout: VIEW, stderr: "", cut: true });
	await assert.rejects(() => readPullRequest(run, "o/r#7"), /output limit/);
});

it("fetches absent commits from a fork's upstream remote without checking out or moving a local branch", async () => {
	let fetched = false;
	const { run, calls } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: VIEW };
		if (s.endsWith("remote -v"))
			return { stdout: "origin\tgit@github.com:me/r.git (fetch)\nupstream\thttps://github.com/o/r.git (fetch)\n" };
		if (s.includes("cat-file -e")) return { exitCode: fetched ? 0 : 1 };
		if (s.includes("fetch --no-tags")) {
			fetched = true;
			return {};
		}
		if (s.includes("merge-base")) return { stdout: MERGE_BASE };
		if (s.includes(" diff ")) return { stdout: DIFF };
		return undefined;
	});
	assert.equal((await readPullRequest(run, "o/r#7")).source, "git");
	assert.ok(calls.some((c) => c.includes("-- upstream refs/pull/7/head")));
	assert.ok(!calls.some((c) => c.includes("-- origin")));
	assert.ok(!calls.some((c) => /checkout|switch|reset/.test(c)));
});

it("reads later GitHub file pages instead of silently dropping files after the first page", async () => {
	const view = JSON.stringify({ ...JSON.parse(VIEW), changedFiles: 101 });
	const entry = (i: number) => ({
		filename: `file${i}.go`,
		status: "modified",
		additions: 1,
		deletions: 1,
		patch: "@@ -1 +1 @@\n-a\n+b",
	});
	const { run, calls } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: view };
		if (s.includes("/compare/")) return { stdout: MERGE_BASE };
		if (s.includes("&page=1")) return { stdout: JSON.stringify(Array.from({ length: 100 }, (_, i) => entry(i))) };
		if (s.includes("&page=2")) return { stdout: JSON.stringify([entry(100)]) };
		return undefined;
	});
	const read = await readPullRequest(run, "o/r#7");
	assert.equal(read.files.length, 101);
	assert.equal(read.files[100]!.path, "file100.go");
	assert.ok(calls.some((c) => c.includes("page=2")));
});

it("fetches the base by commit, then by full branch ref, never by a bare name an option or tag could shadow", async () => {
	const { run, calls } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: VIEW.replace('"main"', '"-main"') };
		if (s.endsWith("remote -v")) return { stdout: "origin\tgit@github.com:o/r.git (fetch)\n" };
		if (s.includes(`cat-file -e ${HEAD}`)) return {};
		if (s.includes("cat-file -e")) return { exitCode: 1 };
		return undefined;
	});
	await readPullRequest(run, "o/r#7").catch(() => undefined);
	const fetches = calls.filter((c) => c.includes(" fetch "));
	assert.deepEqual(
		fetches.map((c) => c.slice(c.indexOf("-- "))),
		[`-- origin ${BASE}`, "-- origin refs/heads/-main"],
	);
});

it("turns off filter drivers and user diff settings that would change the stored diff", async () => {
	const { run, calls } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: VIEW };
		if (s.includes("--get-regexp")) return { stdout: "filter.lfs.clean\nfilter.lfs.process\n" };
		if (s.endsWith("remote -v")) return { stdout: "origin\tgit@github.com:o/r.git (fetch)\n" };
		if (s.includes("cat-file -e")) return {};
		if (s.includes("merge-base")) return { stdout: MERGE_BASE };
		if (s.includes(" diff ")) return { stdout: DIFF };
		return undefined;
	});
	await readPullRequest(run, "o/r#7");
	const diff = calls.find((c) => c.includes(" diff "))!;
	for (const part of [
		"filter.lfs.process=",
		"filter.lfs.clean=",
		"diff.relative=false",
		"diff.external=",
		"color.ui=false",
	])
		assert.ok(diff.includes(part), part);
	assert.ok(diff.includes("--submodule=short"));
	assert.ok(!diff.includes("core.sshCommand"));
});

it("refuses a git diff past the file limit before making a review", async () => {
	const many = Array.from({ length: 10_001 }, (_, i) => `diff --git a/f${i} b/f${i}\n`).join("");
	const { run } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: VIEW };
		if (s.endsWith("remote -v")) return { stdout: "origin\tgit@github.com:o/r.git (fetch)\n" };
		if (s.includes("cat-file -e")) return {};
		if (s.includes("merge-base")) return { stdout: MERGE_BASE };
		if (s.includes(" diff ")) return { stdout: many };
		return undefined;
	});
	await assert.rejects(() => readPullRequest(run, "o/r#7"), /10001 files; a review holds at most 10000/);
});

it("does not mark GitHub's rename-only and empty files cut, and quotes header paths as git does", async () => {
	const view = JSON.stringify({ ...JSON.parse(VIEW), changedFiles: 3 });
	const { run } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: view };
		if (s.includes("/compare/")) return { stdout: MERGE_BASE };
		if (s.includes("/files?"))
			return {
				stdout: JSON.stringify([
					{ filename: "new name.go", previous_filename: "old.go", status: "renamed", additions: 0, deletions: 0 },
					{ filename: "empty.txt", status: "added", additions: 0, deletions: 0 },
					{ filename: 'q"uote.txt', status: "modified", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+x" },
				]),
			};
		return undefined;
	});
	const read = await readPullRequest(run, "o/r#7");
	assert.deepEqual(
		read.files.map((f) => [f.path, f.previous, f.patchCut]),
		[
			["new name.go", "old.go", false],
			["empty.txt", undefined, false],
			['q"uote.txt', undefined, false],
		],
	);
	assert.ok(
		read.files[0]!.patch.startsWith("diff --git a/old.go b/new name.go\nrename from old.go\nrename to new name.go\n"),
	);
	assert.ok(read.files[2]!.patch.startsWith('diff --git "a/q\\"uote.txt" "b/q\\"uote.txt"\n'));
	assert.equal(gitQuote("café/x y.go"), "café/x y.go");
	assert.equal(gitQuote("a\tb"), '"a\\tb"');
});

it("says why it fell back to GitHub when the checkout's fetch failed, and ignores look-alike hosts", async () => {
	const { run, calls } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: VIEW };
		if (s.endsWith("remote -v"))
			return { stdout: "evil\thttps://notgithub.com/o/r (fetch)\norigin\tgit@github.com:o/r.git (fetch)\n" };
		if (s.includes("cat-file -e")) return { exitCode: 1 };
		if (s.includes(" fetch ")) return { exitCode: 128 };
		if (s.includes("/compare/")) return { stdout: MERGE_BASE };
		if (s.includes("/files?"))
			return {
				stdout: JSON.stringify([
					{ filename: "x.go", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b" },
				]),
			};
		return undefined;
	});
	const read = await readPullRequest(run, "o/r#7");
	assert.equal(read.source, "github");
	assert.match(read.notes[0]!, /head commit could not be fetched from origin/);
	assert.ok(!calls.some((c) => c.includes("-- evil")));
});

it("reads .gitattributes and the .pi files at the merge base, never at the PR's head", async () => {
	const { run, calls } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: VIEW };
		if (s.endsWith("remote -v")) return { stdout: "origin\tgit@github.com:o/r.git (fetch)\n" };
		if (s.includes("cat-file -e")) return {};
		if (s.includes("merge-base")) return { stdout: MERGE_BASE };
		if (s.includes(" diff ")) return { stdout: DIFF };
		return undefined;
	});
	await readPullRequest(run, "o/r#7");
	const shows = calls.filter((c) => c.includes(" show "));
	assert.ok(shows.length >= 3, shows.join("\n"));
	for (const show of shows) {
		assert.ok(show.includes(`${MERGE_BASE}:`), show);
		assert.ok(!show.includes(`${HEAD}:`), show);
	}
});
