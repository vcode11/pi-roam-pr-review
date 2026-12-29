// The review kind on the server: what to read, kept at making; the PR, its files and patches (`PatchesStore`) once
// `load` read them on the machine (`load.ts`); the walkthrough, the agent's focus and notes, and each person's view.
// The things layer admits callers.

import {
	arr,
	bool,
	type Ctx,
	callerKeyOf,
	defineFacet,
	invalid,
	map,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
} from "@earendil-works/pi-roam/v1";
import { ConfigFiles, thingServer } from "@earendil-works/pi-roam/v1/server";
import { anchorProblem, highlightProblem, type LineIndex, lineIndex } from "./anchors.ts";
import { DEFAULT_SETTINGS, SettingsSchema, type UserLevel } from "./config.ts";
import { ReviewsFile, serveUserFile, userLevel } from "./config-server.ts";
import {
	type AnchorRecord,
	type FocusRecord,
	FocusSchema,
	type HighlightRecord,
	NOTES_MAX,
	NoteSchema,
	type PersonViewRecord,
	PersonViewSchema,
	PullRequestSchema,
	ReviewFileSchema,
	ReviewKind,
	SourceSchema,
	type StatusRecord,
	StatusSchema,
	StopSchema,
} from "./contract.ts";
import { loadReview, machinesFor, type ReadPullRequest } from "./load.ts";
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
const Request = reviewsPlugin.thingValue(ReviewKind, "request", {
	version: 1,
	schema: obj({ pr: str(), machine: opt(str()), folder: opt(str()) }),
	empty: { pr: "" },
});
const Status = reviewsPlugin.thingValue(ReviewKind, "status", {
	version: 1,
	schema: StatusSchema,
	empty: { kind: "ready" },
});

/** Loads under way on this server, by review: a second caller joins the first. */
const loading = new Map<string, Promise<StatusRecord>>();
const Tour = reviewsPlugin.thingValue(ReviewKind, "tour", { version: 1, schema: arr(StopSchema), empty: [] });
const Focus = reviewsPlugin.thingValue(ReviewKind, "focus", {
	version: 1,
	schema: FocusSchema,
	empty: { seq: 0, highlights: [] },
});
const Notes = reviewsPlugin.thingValue(ReviewKind, "notes", { version: 1, schema: arr(NoteSchema), empty: [] });
const People = reviewsPlugin.thingValue(ReviewKind, "people", { version: 1, schema: map(PersonViewSchema), empty: {} });
const Settings = reviewsPlugin.thingValue(ReviewKind, "settings", {
	version: 1,
	schema: SettingsSchema,
	empty: DEFAULT_SETTINGS,
});

/** What the review server may be given instead of the real thing (tests). */
export type ReviewServerDeps = { readonly read?: ReadPullRequest; readonly user?: () => Promise<UserLevel> };

export default defineFacet((host, self) => {
	self.contribute(ConfigFiles, [ReviewsFile]);
	const file = serveUserFile(host);
	serveReviews(host, { user: () => userLevel(file) });
});

/** Serves the review kind and its patches on `host`. */
export function serveReviews(
	host: Parameters<Parameters<typeof defineFacet>[0]>[0],
	deps: ReviewServerDeps = {},
): void {
	servePatches(host);
	thingServer(host, ReviewKind, {
		values: [Pr, Files, Source, Ready, Request, Status, Tour, Focus, Notes, People, Settings],
		implement: ({ thing, self, caller, workspace }) => {
			const request = Request.at(self, thing);
			const machines = deps.read === undefined ? machinesFor(self, workspace, caller) : undefined;
			const status = Status.at(self, thing);
			const tour = Tour.at(self, thing);
			const focus = Focus.at(self, thing);
			const notes = Notes.at(self, thing);
			const people = People.at(self, thing);
			const settings = Settings.at(self, thing);
			const pr = Pr.at(self, thing);
			const files = Files.at(self, thing);
			const source = Source.at(self, thing);
			const ready = Ready.at(self, thing);
			const store = self.get(PatchesStore, {});
			let paths: ReadonlySet<string> | undefined;
			const has = (path: string) => {
				paths ??= new Set(files.value.value.map((file) => file.path));
				return paths.has(path);
			};
			const indexes = new Map<string, Promise<LineIndex>>();
			const indexOf = (path: string, ctx: Ctx<PiRoamPrincipal>) => {
				if (!has(path)) throw invalid("args", `The review has no file ${path}.`);
				let index = indexes.get(path);
				if (index === undefined) {
					index = store.read({ review: thing, path }, ctx).then((patch) => lineIndex(patch.text));
					index.catch(() => indexes.delete(path));
					indexes.set(path, index);
				}
				return index;
			};
			const checkAnchor = async (anchor: AnchorRecord, ctx: Ctx<PiRoamPrincipal>) => {
				const problem = anchorProblem(await indexOf(anchor.path, ctx), anchor);
				if (problem !== undefined) throw invalid("args", problem);
			};
			const checkHighlights = async (highlights: readonly HighlightRecord[], ctx: Ctx<PiRoamPrincipal>) => {
				for (const highlight of highlights) {
					const problem = highlightProblem(await indexOf(highlight.path, ctx), highlight);
					if (problem !== undefined) throw invalid("args", problem);
				}
			};
			return {
				tour: () => tour.value,
				focus: () => focus.value,
				notes: () => notes.value,
				people: () => people.value,
				settings: () => settings.value,
				setTour: async ({ stops }, ctx) => {
					for (const [index, stop] of stops.entries()) {
						try {
							if (stop.anchor !== undefined) await checkAnchor(stop.anchor, ctx);
							await checkHighlights(stop.highlights, ctx);
						} catch (error) {
							throw invalid(
								"args",
								`Stop ${index + 1} ("${stop.title}"): ${error instanceof Error ? error.message : error}`,
							);
						}
					}
					await tour.update(() => stops, ctx);
					return null;
				},
				go: async ({ stop, anchor, highlights }, ctx) => {
					if ((stop === undefined) === (anchor === undefined))
						throw invalid("args", "Give a stop or an anchor, not both.");
					let next: Omit<FocusRecord, "seq">;
					if (stop !== undefined) {
						const stops = tour.value.value;
						const found = stops[stop];
						if (found === undefined)
							throw invalid(
								"args",
								`The walkthrough has ${stops.length} stops; stop ${stop} is not one (0-based).`,
							);
						if (highlights !== undefined) await checkHighlights(highlights, ctx);
						next = {
							stop,
							...(found.anchor === undefined ? {} : { anchor: found.anchor }),
							highlights: highlights ?? found.highlights,
						};
					} else {
						await checkAnchor(anchor!, ctx);
						await checkHighlights(highlights ?? [], ctx);
						next = { anchor: anchor!, highlights: highlights ?? [] };
					}
					return focus
						.update((current) => ({ ...next, seq: current.seq + 1 }), ctx)
						.then(() => focus.value.value.seq);
				},
				highlight: async ({ highlights }, ctx) => {
					await checkHighlights(highlights, ctx);
					await focus.update((current) => ({ ...current, highlights }), ctx);
					return null;
				},
				note: async ({ anchor, markdown, remove }, ctx) => {
					if (remove !== undefined) {
						if (!notes.value.value.some((note) => note.id === remove))
							throw invalid("args", `The review has no note ${remove}.`);
						await notes.update((current) => current.filter((note) => note.id !== remove), ctx);
						return remove;
					}
					if (anchor === undefined || markdown === undefined)
						throw invalid("args", "Give an anchor and the note's markdown, or remove: a note's id.");
					await checkAnchor(anchor, ctx);
					if (notes.value.value.length >= NOTES_MAX)
						throw invalid("args", `A review holds at most ${NOTES_MAX} notes.`);
					const id = `n${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
					await notes.update((current) => [...current, { id, anchor, markdown }], ctx);
					return id;
				},
				here: async ({ view }, ctx) => {
					const principal = ctx.principal;
					if (principal?.kind !== "person") throw invalid("args", "Only a person reports a view.");
					const key = callerKeyOf(caller);
					const name = "name" in principal && typeof principal.name === "string" ? principal.name : "";
					const entry = { name: name.slice(0, 200), at: Date.now(), view };
					await people.update((current) => {
						const next: Record<string, PersonViewRecord> = {};
						for (const [other, value] of Object.entries(current)) if (other !== key) next[other] = value;
						Object.defineProperty(next, key, {
							value: entry,
							enumerable: true,
							configurable: true,
							writable: true,
						});
						return next;
					}, ctx);
					return null;
				},
				pr: () => pr.value,
				files: () => files.value,
				source: () => source.value,
				ready: () => ready.value,
				status: () => status.value,
				load: async (ctx) => {
					const now = status.value.value;
					if (now.kind === "ready" || now.kind === "duplicate") return now;
					let pending = loading.get(thing);
					if (pending === undefined) {
						pending = loadReview(
							{
								thing,
								workspace,
								caller,
								self,
								input: request.value.value,
								store,
								...(deps.read === undefined ? {} : { read: deps.read }),
								...(deps.user === undefined ? {} : { user: deps.user }),
								...(machines === undefined ? {} : { machines }),
								status: async (next, at) => {
									await status.update(() => next, at);
								},
								write: async ({ pr: read, files: list, source: from, settings: chosen }, at) => {
									paths = undefined;
									await settings.update(() => chosen, at);
									await pr.update(() => read, at);
									await files.update(() => list, at);
									await source.update(() => from, at);
									await ready.update(() => true, at);
								},
							},
							ctx,
						).finally(() => loading.delete(thing));
						loading.set(thing, pending);
					}
					return pending;
				},
				patch: async ({ path }, ctx) => {
					if (!has(path)) throw invalid("args", `The review has no file ${path}.`);
					return store.read({ review: thing, path }, ctx);
				},
			};
		},
		/** A new review keeps what to read; its first holder with Write loads it (`load`). */
		making: async ({ thing, input }, ctx) => {
			await Request.start(thing, input, ctx);
			await Status.start(thing, { kind: "loading", step: "Waiting to read the pull request…" }, ctx);
		},
		/** Its patches go with it. The things layer may run this again; `clear` is safe to repeat. */
		deleted: async (thing, ctx) => {
			await (await ctx.get(PatchesStore, {})).clear({ review: thing }, ctx);
		},
	});
}
