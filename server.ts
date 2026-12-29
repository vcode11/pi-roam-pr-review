// The review kind on the server: the PR and its files as given at making, and the patches the opening agent stores
// after (`PatchesStore`), gated by its write key. The things layer admits callers to the rest.

import { arr, bool, defineFacet, forbidden, invalid, str } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { PullRequestSchema, ReviewFileSchema, ReviewKind, SourceSchema } from "./contract.ts";
import { sha256 } from "./key.ts";
import { reviewsPlugin } from "./plugin.ts";
import { PatchesStore, servePatches } from "./store.ts";

const EMPTY_SHA = "0".repeat(40);

const Pr = reviewsPlugin.thingValue(ReviewKind, "pr", {
	version: 1,
	schema: PullRequestSchema,
	empty: {
		repo: "unknown/repository",
		number: 1,
		title: "",
		url: "",
		author: "",
		body: "",
		draft: false,
		baseRef: "",
		headRef: "",
		baseSha: EMPTY_SHA,
		headSha: EMPTY_SHA,
		mergeBase: EMPTY_SHA,
	},
});
const Files = reviewsPlugin.thingValue(ReviewKind, "files", { version: 1, schema: arr(ReviewFileSchema), empty: [] });
const Source = reviewsPlugin.thingValue(ReviewKind, "source", { version: 1, schema: SourceSchema, empty: "git" });
const Ready = reviewsPlugin.thingValue(ReviewKind, "ready", { version: 1, schema: bool(), empty: false });
const Writer = reviewsPlugin.thingValue(ReviewKind, "writer", { version: 1, schema: str(), empty: "" });

export default defineFacet((host) => {
	servePatches(host);
	thingServer(host, ReviewKind, {
		values: [Pr, Files, Source, Ready, Writer],
		implement: ({ thing, self }) => {
			const pr = Pr.at(self, thing);
			const files = Files.at(self, thing);
			const source = Source.at(self, thing);
			const ready = Ready.at(self, thing);
			const writer = Writer.at(self, thing);
			const store = self.get(PatchesStore, {});
			let paths: ReadonlySet<string> | undefined;
			const has = (path: string) => {
				paths ??= new Set(files.value.value.map((file) => file.path));
				return paths.has(path);
			};
			const mayWrite = async (key: string) => {
				if (ready.value.value) throw invalid("args", "A ready review cannot change.");
				if (writer.value.value === "" || (await sha256(key)) !== writer.value.value)
					throw forbidden("Only the agent that opened the review stores its patches.");
			};
			return {
				pr: () => pr.value,
				files: () => files.value,
				source: () => source.value,
				ready: () => ready.value,
				patch: async ({ path }, ctx) => {
					if (!has(path)) throw invalid("args", `The review has no file ${path}.`);
					return store.read({ review: thing, path }, ctx);
				},
				addPatches: async ({ key, patches }, ctx) => {
					await mayWrite(key);
					for (const { path } of patches) if (!has(path)) throw invalid("args", `The review has no file ${path}.`);
					await store.add({ review: thing, patches }, ctx);
					return null;
				},
				markReady: async ({ key }, ctx) => {
					await mayWrite(key);
					const { count } = await store.stored({ review: thing }, ctx);
					if (count !== files.value.value.length)
						throw invalid("args", "Store every patch before marking the review ready.");
					await ready.update(() => true, ctx);
					return null;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			await Pr.start(thing, input.pr, ctx);
			await Files.start(thing, input.files, ctx);
			await Source.start(thing, input.source, ctx);
			await Writer.start(thing, input.writer, ctx);
		},
		/** Its patches go with it. The things layer may run this again; `clear` is safe to repeat. */
		deleted: async (thing, ctx) => {
			await (await ctx.get(PatchesStore, {})).clear({ review: thing }, ctx);
		},
	});
});
