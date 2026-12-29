// Reading a pull request: a checkout diffs at the pinned commits from the merge base; elsewhere GitHub's diff is used.
import assert from "node:assert/strict";
import { it } from "node:test";
import { parsePullRequestRef, type Run, readPullRequest } from "../github.ts";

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
		if (s.endsWith("remote get-url origin")) return { stdout: "git@github.com:o/r.git\n" };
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
		calls.some((c) => c.includes(`diff --no-color --no-ext-diff --no-textconv --find-renames ${MERGE_BASE} ${HEAD}`)),
	);
	assert.ok(!calls.some((c) => c.includes("fetch")));
});

it("uses GitHub's diff outside a checkout of the PR's repository", async () => {
	const { run } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: VIEW };
		if (s.endsWith("remote get-url origin")) return { stdout: "https://github.com/other/repo\n" };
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

it("fetches absent commits without checking out or moving a local branch", async () => {
	let fetched = false;
	const { run, calls } = fake((argv) => {
		const s = argv.join(" ");
		if (s.startsWith("gh pr view")) return { stdout: VIEW };
		if (s.endsWith("remote get-url origin")) return { stdout: "git@github.com:o/r.git" };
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
	assert.ok(calls.some((c) => c.includes("origin pull/7/head")));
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
