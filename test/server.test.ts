import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { ReviewKind } from "../contract.ts";
import { randomKey, sha256 } from "../key.ts";
import { reviewsPlugin } from "../plugin.ts";
import server from "../server.ts";
import { whereSection } from "../walkthrough.ts";

let k: KindServer<typeof ReviewKind>;
beforeEach(async () => {
	k = await kindServer(
		{ name: reviewsPlugin.name, root: fileURLToPath(new URL("../", import.meta.url)), server },
		ReviewKind,
		context,
	);
});
afterEach(() => k.close());

it("refuses incomplete snapshots, writes without the opening key or after readiness, and retains patches across reload", async () => {
	const ann = await k.person("Ann");
	const key = randomKey();
	const review = await k.thingIn(k.pi, "Review", {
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
			headSha: "b".repeat(40),
			mergeBase: "c".repeat(40),
		},
		source: "git",
		files: [{ path: "x.go", status: "modified", additions: 1, deletions: 1, binary: false }],
		writer: await sha256(key),
	});
	await k.holding(ann, k.pi, review, async (ref, ctx) => {
		await assert.rejects(() => ref.markReady!({ key }, ctx), /every patch/);
		await assert.rejects(
			() =>
				ref.addPatches!(
					{ key: randomKey(), patches: [{ path: "x.go", patch: { text: "fake", cut: false } }] },
					ctx,
				),
			/opened the review/,
		);
		await assert.rejects(() => ref.patch!({ path: "x.go" }, ctx), /not stored/);
		await assert.rejects(
			() => ref.addPatches!({ key, patches: [{ path: "missing", patch: { text: "bad", cut: false } }] }, ctx),
			/no file/,
		);
		await ref.addPatches!({ key, patches: [{ path: "x.go", patch: { text: "-old\n+new\n", cut: false } }] }, ctx);
		await ref.markReady!({ key }, ctx);
		await assert.rejects(
			() => ref.addPatches!({ key, patches: [{ path: "x.go", patch: { text: "changed", cut: false } }] }, ctx),
			/cannot change/,
		);
	});
	await k.reload();
	await k.holding(ann, k.pi, review, async (ref, ctx) => {
		assert.equal(ref.ready!.value, true);
		assert.deepEqual(await ref.patch!({ path: "x.go" }, ctx), { text: "-old\n+new\n", cut: false });
	});
	const viewer = await k.person("Viewer");
	await k.role(k.pi, review, { kind: "person", person: viewer.person }, "viewer");
	const granted = await k.granted(viewer, k.pi, review);
	assert.ok(granted.includes("patch"));
	assert.ok(!granted.includes("addPatches"));
});

const PATCH =
	"diff --git a/x.go b/x.go\n--- a/x.go\n+++ b/x.go\n@@ -10,2 +10,3 @@\n keep()\n-old(1)\n+retry(ctx, fn)\n+done()\n";

/** A ready review of one file with `PATCH` stored, held by Ann (Participant) for `fn`. */
async function withReview(fn: Parameters<KindServer<typeof ReviewKind>["holding"]>[3]) {
	const ann = await k.person("Ann");
	const key = randomKey();
	const review = await k.thingIn(k.pi, "Review", {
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
			headSha: "b".repeat(40),
			mergeBase: "c".repeat(40),
		},
		source: "git",
		files: [{ path: "x.go", status: "modified", additions: 2, deletions: 1, binary: false }],
		writer: await sha256(key),
	});
	await k.holding(ann, k.pi, review, async (ref, ctx) => {
		await ref.addPatches!({ key, patches: [{ path: "x.go", patch: { text: PATCH, cut: false } }] }, ctx);
		await ref.markReady!({ key }, ctx);
	});
	return { ann, review, run: () => k.holding(ann, k.pi, review, fn) };
}

it("refuses anchors outside the diff and highlights past a line's end, naming the nearest lines", async () => {
	const { run } = await withReview(async (ref, ctx) => {
		await assert.rejects(
			() =>
				ref.setTour!(
					{ stops: [{ title: "Retry", anchor: { path: "x.go", side: "new", line: 40 }, highlights: [] }] },
					ctx,
				),
			/Stop 1 \("Retry"\): x\.go has no line 40 on the new side.*nearest lines there: 10, 11, 12/,
		);
		await assert.rejects(
			() =>
				ref.highlight!(
					{ highlights: [{ path: "x.go", side: "new", line: 11, start: 0, end: 15, tone: "focus" }] },
					ctx,
				),
			/has 14 columns; end 15 is past it/,
		);
		await assert.rejects(
			() => ref.go!({ anchor: { path: "x.go", side: "old", line: 12 } }, ctx),
			/no line 12 on the old side/,
		);
		await ref.setTour!(
			{
				stops: [
					{
						title: "Retry",
						anchor: { path: "x.go", side: "new", line: 11, endLine: 12 },
						highlights: [{ path: "x.go", side: "new", line: 11, start: 0, end: 5, tone: "focus" }],
					},
				],
			},
			ctx,
		);
		assert.equal(await ref.go!({ stop: 0 }, ctx), 1);
		assert.equal(await ref.go!({ stop: 0 }, ctx), 2);
		assert.deepEqual(ref.focus!.value.highlights[0]?.end, 5);
		await assert.rejects(() => ref.go!({ stop: 1 }, ctx), /has 1 stops; stop 1 is not one/);
	});
	await run();
});

it("keeps one live view per person instead of one per call or one for all", async () => {
	const { review, run } = await withReview(async (ref, ctx) => {
		await ref.here!({ view: { path: "x.go", side: "new", from: 10, to: 12 } }, ctx);
		await ref.here!({ view: { path: "x.go", side: "new", from: 11, to: 12, stop: 0 } }, ctx);
		const people = Object.values(ref.people!.value);
		assert.equal(people.length, 1);
		assert.equal(people[0]!.name, "Ann");
		assert.equal(people[0]!.view.from, 11);
	});
	await run();
	const bob = await k.person("Bob");
	await k.role(k.pi, review, { kind: "person", person: bob.person }, "viewer");
	await k.holding(bob, k.pi, review, async (ref, ctx) => {
		await ref.here!({ view: { path: "x.go", side: "old", from: 10, to: 11 } }, ctx);
		assert.equal(Object.keys(ref.people!.value).length, 2);
		assert.equal(ref.go, undefined);
	});
});

it("tells the agent each person's lines, selection and stop, and leaves out a review no one looks at", async () => {
	const { review, run } = await withReview(async (ref, ctx) => {
		const held = [{ thing: review, ref }] as unknown as Parameters<typeof whereSection>[0];
		const section = whereSection(held);
		assert.equal(section.key, "pr-review");
		const render = () => section.render({} as never, context);
		assert.equal(await render(), undefined);
		await ref.setTour!(
			{ stops: [{ title: "Retry", anchor: { path: "x.go", side: "new", line: 11 }, highlights: [] }] },
			ctx,
		);
		await ref.here!(
			{
				view: {
					path: "x.go",
					side: "new",
					from: 10,
					to: 12,
					stop: 0,
					selection: { path: "x.go", side: "new", line: 11, endLine: 11, start: 0, end: 5, text: "retry" },
				},
			},
			ctx,
		);
		const text = String(await render());
		assert.match(text, /<review id="[^"]+" pr="o\/r#7" head="bbbbbbbbbb" stops="1">/);
		assert.match(
			text,
			/"Ann": viewing x\.go new 10-12; at stop 1\/1 "Retry"; selected x\.go new 11 cols 0-5: "retry"/,
		);
		await ref.go!({ stop: 0 }, ctx);
		assert.match(String(await render()), /Your focus: stop 1\/1 "Retry" \(x\.go new 11\)/);
	});
	await run();
});
