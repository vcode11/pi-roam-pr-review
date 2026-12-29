// The settings: a bad field in the user's file is skipped and reported, not fatal; the nearest level wins; the
// repository's files are read at the PR's head and their rules apply when a review loads.
import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, defineFacet, until, Workspace } from "@earendil-works/pi-roam/v1";
import { ConfigFiles } from "@earendil-works/pi-roam/v1/server";
import { kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { parseUserFile, resolveSettings, type UserLevel } from "../config.ts";
import { ReviewsFile, serveUserFile } from "../config-server.ts";
import { type ReviewId, ReviewKind } from "../contract.ts";
import { parseDiff } from "../diff.ts";
import { type Run, readPullRequest } from "../github.ts";
import { reviewsPlugin } from "../plugin.ts";
import { serveReviews } from "../server.ts";

const HEAD = "b".repeat(40);

it("skips and reports a bad or unknown field instead of dropping the user's file", () => {
	const { level, problems } = parseUserFile({
		guide: "notes/guide.md",
		filter: { hide: ["**/BUILD.bazel", "[z-a]"], keep: "pentest/**", tests: "show" },
		walkthrough: { stops: [7, 5], questions: "some", subagentLines: 200, depth: 3 },
		verdict: true,
	});
	assert.deepEqual(level, {
		filter: { hide: ["**/BUILD.bazel"], tests: "show" },
		walkthrough: { questions: "some", subagentLines: 200 },
	});
	assert.deepEqual(
		problems.map((p) => p.at),
		["/guide", "/filter/hide/1", "/filter/keep", "/walkthrough/stops", "/walkthrough/depth", "/verdict"],
	);
});

it("adds the repository's rules to the user's, lets its tests setting win, and appends its guide to the user's", () => {
	const user: UserLevel = {
		level: { filter: { hide: ["**/BUILD.bazel"], tests: "hide" }, walkthrough: { stops: { min: 3, max: 4 } } },
		guide: { path: "~/guide.md", text: "# Mine\n" },
		notes: [],
	};
	const repo = {
		json: JSON.stringify({ filter: { keep: ["loadtest/**"], tests: "show" }, walkthrough: { stops: [1, 1] } }),
		guide: "Read the migrations first.\n",
	};
	const resolved = resolveSettings(user, repo, HEAD);
	assert.deepEqual(resolved.filter, { hide: ["**/BUILD.bazel"], keep: ["loadtest/**"], tests: "show" });
	assert.deepEqual(resolved.walkthrough.stops, { min: 3, max: 4 });
	const record = resolved.record(400);
	assert.match(
		record.guide,
		/^# Mine\n\n## This repository's guide \(\.pi\/review\.md\)\n\nRead the migrations first\.\n/,
	);
	assert.match(record.guide, /Stops: 3 to 4\./);
	assert.match(record.guide, /400 changed lines .* more than the limit of 300\. Spawn a reviewer subagent/);
	assert.deepEqual(record.problems, [
		".pi/review.json/walkthrough is not read from .pi/review.json (only filter is); skipped",
	]);
});

it("reads the repository's review files at the merge base, never the PR's head, from a checkout and from GitHub", async () => {
	const view = JSON.stringify({
		number: 7,
		changedFiles: 1,
		title: "Fix",
		url: "https://github.com/o/r/pull/7",
		author: { login: "ann" },
		body: "",
		isDraft: false,
		baseRefName: "main",
		headRefName: "fix",
		baseRefOid: "a".repeat(40),
		headRefOid: HEAD,
	});
	const rules = '{ "filter": { "keep": ["e2e/**"] } }';
	const fake =
		(remote: string): Run =>
		async (argv) => {
			const s = argv.join(" ");
			const out = (stdout: string) => ({ exitCode: 0, stdout, stderr: "", cut: false });
			if (s.startsWith("gh pr view")) return out(view);
			if (s.endsWith("remote -v")) return out(`origin\tgit@github.com:${remote}.git (fetch)\n`);
			if (s.includes("cat-file -e")) return out("");
			if (s.includes("merge-base") || s.includes("/compare/")) return out(`${"c".repeat(40)}\n`);
			if (s.includes(" diff "))
				return out("diff --git a/x.go b/x.go\n--- a/x.go\n+++ b/x.go\n@@ -1 +1 @@\n-a\n+b\n");
			if (s.includes("/pulls/7/files?"))
				return out(
					JSON.stringify([
						{ filename: "x.go", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b" },
					]),
				);
			const base = "c".repeat(40);
			if (s.includes(`show ${base}:.pi/review.json`) || s.includes(`contents/.pi/review.json?ref=${base}`))
				return out(rules);
			if (s.includes(`${HEAD}:.pi/`) || s.includes(`?ref=${HEAD}`)) return out('{ "filter": { "hide": ["**"] } }');
			return { exitCode: 1, stdout: "", stderr: "", cut: false };
		};
	assert.deepEqual((await readPullRequest(fake("o/r"), "o/r#7")).repo, { json: rules });
	const github = await readPullRequest(fake("other/repo"), "o/r#7");
	assert.equal(github.source, "github");
	assert.deepEqual(github.repo, { json: rules });
});

it("hides and keeps files by the user's and the repository's rules when a review loads", async () => {
	const patch = (path: string) =>
		`diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`;
	const server = defineFacet((host, self) => {
		self.contribute(ConfigFiles, [ReviewsFile]);
		serveUserFile(host);
		serveReviews(host, {
			user: async () => ({ level: { filter: { hide: ["**/BUILD.bazel"] } }, notes: [] }),
			read: async () => ({
				pr: {
					repo: "o/r",
					number: 7,
					title: "Fix",
					url: "https://github.com/o/r/pull/7",
					author: "ann",
					body: "",
					draft: false,
					baseRef: "main",
					headRef: "fix",
					baseSha: "a".repeat(40),
					headSha: HEAD,
					mergeBase: "c".repeat(40),
				},
				files: parseDiff(patch("x.go") + patch("svc/BUILD.bazel") + patch("pentest/scan_test.go")),
				attributes: "",
				source: "git",
				notes: [],
				repo: { json: '{ "filter": { "keep": ["pentest/**"] } }' },
			}),
		});
	});
	const k = await kindServer(
		{ name: reviewsPlugin.name, root: fileURLToPath(new URL("../", import.meta.url)), server },
		ReviewKind,
		context,
	);
	try {
		const ann = await k.person("Ann");
		const review = await k.host.root(
			async (ctx) => {
				const pi = await ctx.get(Workspace, { workspace: k.pi });
				await until(pi.state, () => pi.makeThing !== undefined, within("Make in Pi", ctx));
				return (await pi.makeThing!({ kind: ReviewKind.name, name: "Review", input: { pr: "o/r#7" } }, ctx))
					.thing as ReviewId;
			},
			context,
			{ principal: ann },
		);
		await k.holding(ann, k.pi, review, async (ref, ctx) => {
			assert.equal((await ref.load!(ctx)).kind, "ready");
			assert.deepEqual(
				ref.files!.value.map((file) => [file.path, file.hidden]),
				[
					["x.go", undefined],
					["svc/BUILD.bazel", "rule"],
					["pentest/scan_test.go", undefined],
				],
			);
			assert.equal(ref.settings!.value.coreLines, 4);
			assert.deepEqual(ref.settings!.value.filter.keep, ["pentest/**"]);
		});
	} finally {
		await k.close();
	}
});

it("keeps the one-stop-per-turn rules and some questions when the user's guide replaces the default", () => {
	const record = resolveSettings(
		{ level: {}, guide: { path: "~/g.md", text: "# Mine\n" }, notes: [] },
		undefined,
		HEAD,
	).record(10);
	assert.equal(record.walkthrough.questions, "some");
	assert.match(record.guide, /^# Mine\n/);
	assert.match(record.guide, /Never explain more than one stop in a message\./);
	assert.match(record.guide, /browsing/);
});
