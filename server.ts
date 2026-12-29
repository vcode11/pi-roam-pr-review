// The review kind on the server: the PR and its files as given at making, and the patches the opening agent stores
// after. The things layer admits callers; nothing here checks one.

import { arr, bool, defineFacet, invalid, map } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	PatchSchema,
	PullRequestSchema,
	type ReviewFileRecord,
	ReviewFileSchema,
	ReviewKind,
	SourceSchema,
} from "./contract.ts";
import { reviewsPlugin } from "./plugin.ts";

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
const Patches = reviewsPlugin.thingValue(ReviewKind, "patches", { version: 1, schema: map(PatchSchema), empty: {} });

export default defineFacet((host) => {
	thingServer(host, ReviewKind, {
		values: [Pr, Files, Source, Ready, Patches],
		implement: ({ thing, self }) => {
			const pr = Pr.at(self, thing);
			const files = Files.at(self, thing);
			const source = Source.at(self, thing);
			const ready = Ready.at(self, thing);
			const patches = Patches.at(self, thing);
			const fileAt = (path: string): ReviewFileRecord | undefined => files.value.value.find((f) => f.path === path);
			return {
				pr: () => pr.value,
				files: () => files.value,
				source: () => source.value,
				ready: () => ready.value,
				patch: async ({ path }) => {
					if (fileAt(path) === undefined) throw invalid("args", `The review has no file ${path}.`);
					const stored = Object.hasOwn(patches.value.value, path) ? patches.value.value[path] : undefined;
					if (stored === undefined) throw invalid("args", `The patch of ${path} is not stored yet.`);
					return stored;
				},
				addPatches: async ({ patches: added }, ctx) => {
					if (ready.value.value) throw invalid("args", "A ready review cannot change.");
					for (const { path } of added) {
						if (fileAt(path) === undefined) throw invalid("args", `The review has no file ${path}.`);
					}
					await patches.update((current) => {
						const next = { ...current };
						for (const { path, patch } of added)
							Object.defineProperty(next, path, {
								value: patch,
								enumerable: true,
								configurable: true,
								writable: true,
							});
						return next;
					}, ctx);
					return null;
				},
				markReady: async (ctx) => {
					if (files.value.value.some((file) => !Object.hasOwn(patches.value.value, file.path)))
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
		},
	});
});
