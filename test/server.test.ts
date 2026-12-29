import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { ReviewKind } from "../contract.ts";
import { randomKey, sha256 } from "../key.ts";
import { reviewsPlugin } from "../plugin.ts";
import server from "../server.ts";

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
