// The review kind on the server: what to read, kept at making; the PR, its files and patches (`PatchesStore`) once
// `load` read them on the machine (`load.ts`); the walkthrough, the agent's focus and notes, and each person's view.
// The things layer admits callers.

import {
	arr,
	bool,
	type Ctx,
	callerKeyOf,
	defineFacet,
	int,
	invalid,
	obj,
	opt,
	type PiRoamPrincipal,
	type SessionId,
	str,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConfigFiles, ServerRuntime, thingServer, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { anchorProblem, highlightProblem, type LineIndex, lineIndex } from "./anchors.ts";
import { DEFAULT_SETTINGS, SettingsSchema, type UserLevel } from "./config.ts";
import { ReviewsFile, serveUserFile, userLevel } from "./config-server.ts";
import {
	type AnchorRecord,
	COMMENTS_MAX,
	COMMENTS_PER_AUTHOR,
	type CommentRecord,
	CommentSchema,
	type FocusRecord,
	FocusSchema,
	type HighlightRecord,
	MARKS_PER_PERSON,
	type MarkRecord,
	MarkSchema,
	NOTES_MAX,
	type NoteRecord,
	NoteSchema,
	PullRequestSchema,
	ReviewFileSchema,
	ReviewKind,
	SourceSchema,
	STOPS_MAX,
	type StatusRecord,
	StatusSchema,
	StopSchema,
	type ViewRecord,
} from "./contract.ts";
import { loadReview, machinesFor, type ReadPullRequest } from "./load.ts";
import { reviewsPlugin } from "./plugin.ts";
import { askAgent, sendComments } from "./send.ts";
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
/** The session Send delivers comments to: the making agents' own, or the place when it is a session; none else. */
const Session = reviewsPlugin.thingValue(ReviewKind, "session", { version: 1, schema: str(), empty: "" });

/** Who made the review (a caller key: `person:…` or `worker:…`); none for one made by server code. */
const Maker = reviewsPlugin.thingValue(ReviewKind, "maker", { version: 1, schema: str(), empty: "" });
const Status = reviewsPlugin.thingValue(ReviewKind, "status", {
	version: 2,
	schema: StatusSchema,
	empty: { kind: "ready" },
	// Version 2 added the optional load stage: a stored status reads as it was.
	migrate: (old) => old as StatusRecord,
});

/** Loads under way on this server, by review: a second caller joins the first. */
const loading = new Map<string, Promise<StatusRecord>>();
const Tour = reviewsPlugin.thingValue(ReviewKind, "tour", { version: 1, schema: arr(StopSchema), empty: [] });
const Focus = reviewsPlugin.thingValue(ReviewKind, "focus", {
	version: 1,
	schema: FocusSchema,
	empty: { seq: 0, highlights: [] },
});
const Notes = reviewsPlugin.thingValue(ReviewKind, "notes", {
	version: 2,
	schema: arr(NoteSchema),
	empty: [],
	// Version 2 added the optional tone: stored notes read as they were.
	migrate: (old) => old as NoteRecord[],
});
const Settings = reviewsPlugin.thingValue(ReviewKind, "settings", {
	version: 1,
	schema: SettingsSchema,
	empty: DEFAULT_SETTINGS,
});
const Overview = reviewsPlugin.thingValue(ReviewKind, "overview", { version: 1, schema: str(), empty: "" });
const Stored = reviewsPlugin.thingValue(ReviewKind, "stored", { version: 1, schema: int({ min: 0 }), empty: 0 });
/** Whether the agent said more stops follow the ones written. */
const TourMore = reviewsPlugin.thingValue(ReviewKind, "tour-more", { version: 1, schema: bool(), empty: false });
const Comments = reviewsPlugin.thingValue(ReviewKind, "comments", {
	version: 2,
	schema: arr(CommentSchema),
	empty: [],
	// Version 2 bounds a body at 4,000 characters: a longer stored one is cut there.
	migrate: (old) => (old as CommentRecord[]).map((each) => ({ ...each, body: each.body.slice(0, 4000) })),
});
const Marks = reviewsPlugin.thingValue(ReviewKind, "marks", { version: 1, schema: arr(MarkSchema), empty: [] });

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
		values: [
			Pr,
			Files,
			Source,
			Ready,
			Request,
			Status,
			Maker,
			Session,
			Tour,
			Focus,
			Notes,
			Settings,
			Marks,
			Comments,
			Stored,
			TourMore,
			Overview,
		],
		implement: ({ thing, self, caller, workspace }) => {
			const request = Request.at(self, thing);
			const machines = deps.read === undefined ? machinesFor(self, workspace, caller) : undefined;
			const status = Status.at(self, thing);
			const maker = Maker.at(self, thing);
			const session = Session.at(self, thing);
			const stored = Stored.at(self, thing);
			const overview = Overview.at(self, thing);
			const tourMore = TourMore.at(self, thing);
			const callerKey = callerKeyOf(caller);
			const tour = Tour.at(self, thing);
			const focus = Focus.at(self, thing);
			const notes = Notes.at(self, thing);
			const settings = Settings.at(self, thing);
			const marks = Marks.at(self, thing);
			const comments = Comments.at(self, thing);
			const runtime = self.registry(ServerRuntime);
			const writer = (ctx: Ctx<PiRoamPrincipal>): CommentRecord["author"] => {
				const principal = ctx.principal;
				if (principal?.kind === "person") {
					const name = "name" in principal && typeof principal.name === "string" ? principal.name : "";
					return { kind: "person", name: name.slice(0, 200), key: callerKey };
				}
				return { kind: "agent", name: "Agent", key: callerKey };
			};
			const newId = (prefix: string) =>
				`${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 46656).toString(36)}`;
			const threadOf = (thread: string) => {
				const found = comments.value.value.find((each) => each.id === thread && each.thread === "");
				if (found === undefined) throw invalid("args", `The review has no thread ${thread}.`);
				return found;
			};
			const addComment = async (comment: CommentRecord, ctx: Ctx<PiRoamPrincipal>) => {
				const all = comments.value.value;
				if (all.length >= COMMENTS_MAX) throw invalid("args", `A review holds at most ${COMMENTS_MAX} comments.`);
				if (all.filter((each) => each.author.key === comment.author.key).length >= COMMENTS_PER_AUTHOR)
					throw invalid("args", `One author writes at most ${COMMENTS_PER_AUTHOR} comments in a review.`);
				await comments.update((current) => [...current, comment], ctx);
			};
			const personOf = (ctx: Ctx<PiRoamPrincipal>) => {
				const principal = ctx.principal;
				if (principal?.kind !== "person") throw invalid("args", "Only a person marks code.");
				const name = "name" in principal && typeof principal.name === "string" ? principal.name : "";
				return { key: callerKey, name: name.slice(0, 200) };
			};
			const pr = Pr.at(self, thing);
			const files = Files.at(self, thing);
			const source = Source.at(self, thing);
			const ready = Ready.at(self, thing);
			const store = self.get(PatchesStore, {});
			const views = store.views.at(thing);
			let paths: ReadonlySet<string> | undefined;
			const has = (path: string) => {
				// Kept only once ready: before a load stores the files there are none to know.
				const known = paths ?? new Set(files.value.value.map((file) => file.path));
				if (ready.value.value) paths = known;
				return known.has(path);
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
			/** Refuses a view naming a file the review has not, or lines not in its diff. */
			const checkView = async (view: ViewRecord, ctx: Ctx<PiRoamPrincipal>) => {
				const lines = (path: string, side: "old" | "new", numbers: readonly (number | undefined)[]) =>
					indexOf(path, ctx).then((index) => {
						for (const line of numbers)
							if (line !== undefined && !index[side].has(line))
								throw invalid("args", `${path} has no line ${line} on the ${side} side in the diff.`);
					});
				if (view.path !== undefined) await lines(view.path, view.side ?? "new", [view.from, view.to]);
				const selection = view.selection;
				if (selection !== undefined)
					await lines(selection.path, selection.side, [selection.line, selection.endLine]);
				if (view.stop !== undefined && view.stop >= tour.value.value.length)
					throw invalid("args", `The walkthrough has no stop ${view.stop + 1}.`);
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
				people: () => views,
				settings: () => settings.value,
				marks: () => marks.value,
				// Each caller sees the sent threads and their own drafts only.
				comments: () =>
					self.derive([comments.value], ([all]) =>
						all.filter((each) => each.state !== "draft" || each.author.key === callerKey),
					),
				comment: async ({ anchor, body }, ctx) => {
					const author = writer(ctx);
					if (author.kind !== "person")
						throw invalid("args", "Agents reply in threads; a new comment is a person's.");
					await checkAnchor(anchor, ctx);
					const index = await indexOf(anchor.path, ctx);
					const quote: string[] = [];
					for (let line = anchor.line; line <= (anchor.endLine ?? anchor.line); line++)
						quote.push(index[anchor.side].get(line) ?? "");
					const id = newId("c");
					await addComment(
						{
							id,
							thread: "",
							path: anchor.path,
							side: anchor.side,
							line: anchor.line,
							endLine: anchor.endLine ?? anchor.line,
							quote: quote.join("\n").slice(0, 2000),
							body,
							author,
							state: "draft",
							at: Date.now(),
						},
						ctx,
					);
					return id;
				},
				reply: async ({ thread, body }, ctx) => {
					const root = threadOf(thread);
					if (root.state === "draft") throw invalid("args", "That thread is a draft: it is not sent yet.");
					const author = writer(ctx);
					const id = newId("r");
					await addComment(
						{
							...root,
							id,
							thread,
							quote: "",
							body,
							author,
							state: author.kind === "person" ? "draft" : "sent",
							at: Date.now(),
						},
						ctx,
					);
					if (root.state === "resolved")
						await comments.update(
							(current) => current.map((each) => (each.id === thread ? { ...each, state: "sent" } : each)),
							ctx,
						);
					return id;
				},
				dropDraft: async ({ id }, ctx) => {
					const found = comments.value.value.find((each) => each.id === id);
					if (found === undefined || found.state !== "draft" || found.author.key !== callerKey)
						throw invalid("args", `You have no draft ${id}.`);
					await comments.update((current) => current.filter((each) => each.id !== id && each.thread !== id), ctx);
					return null;
				},
				removeComment: async ({ id }, ctx) => {
					const found = comments.value.value.find((each) => each.id === id);
					if (found === undefined) throw invalid("args", `The review has no comment ${id}.`);
					if (found.author.key !== callerKey) throw invalid("args", "Only who wrote a comment removes it.");
					const others = comments.value.value.some((each) => each.thread === id && each.author.key !== callerKey);
					await comments.update(
						(current) =>
							others
								? current.map((each) =>
										each.id === id
											? { ...each, body: "This comment was deleted by its author.", quote: "" }
											: each,
									)
								: current.filter((each) => each.id !== id && each.thread !== id),
						ctx,
					);
					return null;
				},
				send: async (ctx) => {
					if (writer(ctx).kind !== "person") throw invalid("args", "Only a person sends comments.");
					const drafts = comments.value.value.filter(
						(each) => each.state === "draft" && each.author.key === callerKey,
					);
					if (drafts.length === 0) return 0;
					if (session.value.value === "")
						throw invalid("args", "This review is in no session: there is no agent to send comments to.");
					const threads = new Map(
						comments.value.value.filter((each) => each.thread === "").map((each) => [each.id, each]),
					);
					await sendComments(
						{
							host: runtime.value.host,
							session: session.value.value as SessionId,
							review: thing,
							pr: pr.value.value,
							drafts,
							threads,
						},
						ctx,
					);
					const sent = new Set(drafts.map((each) => each.id));
					await comments.update(
						(current) => current.map((each) => (sent.has(each.id) ? { ...each, state: "sent" } : each)),
						ctx,
					);
					return drafts.length;
				},
				resolve: async ({ thread, open }, ctx) => {
					const root = threadOf(thread);
					if (root.state === "draft")
						throw invalid("args", "A draft is not sent yet: there is nothing to resolve.");
					await comments.update(
						(current) =>
							current.map((each) =>
								each.id === thread ? { ...each, state: open === true ? "sent" : "resolved" } : each,
							),
						ctx,
					);
					return null;
				},
				mark: async ({ selection }, ctx) => {
					const { key, name } = personOf(ctx);
					const index = await indexOf(selection.path, ctx);
					const lines = {
						path: selection.path,
						side: selection.side,
						line: selection.line,
						endLine: selection.endLine,
					};
					// A selection may cross the gap between hunks: its ends must be lines of the diff.
					const ends = [selection.line, selection.endLine].find((line) => !index[selection.side].has(line));
					const problem =
						selection.start !== undefined && selection.end !== undefined && selection.line === selection.endLine
							? highlightProblem(index, { ...lines, start: selection.start, end: selection.end })
							: ends === undefined
								? selection.endLine < selection.line
									? `endLine ${selection.endLine} is before line ${selection.line}.`
									: undefined
								: `${selection.path} has no line ${ends} on the ${selection.side} side in the diff.`;
					if (problem !== undefined) throw invalid("args", problem);
					const id = `m${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
					const mark: MarkRecord = { id, by: key, name, at: Date.now(), ...selection };
					await marks.update((current) => {
						const own = current.filter((each) => each.by === key);
						const drop = own.length >= MARKS_PER_PERSON ? own[0]?.id : undefined;
						return [...current.filter((each) => each.id !== drop), mark];
					}, ctx);
					return id;
				},
				unmark: async ({ id }, ctx) => {
					const { key } = personOf(ctx);
					const found = marks.value.value.find((each) => each.id === id);
					if (found === undefined) throw invalid("args", `The review has no mark ${id}.`);
					if (found.by !== key) throw invalid("args", "That mark is someone else's.");
					await marks.update((current) => current.filter((each) => each.id !== id), ctx);
					return null;
				},
				setTour: async ({ stops, append, more }, ctx) => {
					const before = append === true ? tour.value.value.length : 0;
					if (before + stops.length > STOPS_MAX)
						throw invalid("args", `A walkthrough holds at most ${STOPS_MAX} stops; it has ${before}.`);
					for (const [at, stop] of stops.entries()) {
						const index = before + at;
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
					await tour.update((current) => (append === true ? [...current, ...stops] : stops), ctx);
					await tourMore.update(() => more === true, ctx);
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
								`The walkthrough has ${stops.length} stops; stop ${stop + 1} is not one of them.`,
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
				note: async ({ anchor, markdown, tone, remove }, ctx) => {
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
					await notes.update(
						(current) => [...current, { id, anchor, markdown, ...(tone === undefined ? {} : { tone }) }],
						ctx,
					);
					return id;
				},
				setOverview: async ({ markdown }, ctx) => {
					await overview.update(() => markdown, ctx);
					return null;
				},
				askTour: async (ctx) => {
					if (session.value.value === "")
						throw invalid("args", "This review is in no session: there is no agent to ask.");
					await askAgent(
						{
							host: runtime.value.host,
							session: session.value.value as SessionId,
							text: `Walk me through the review of ${pr.value.value.repo}#${pr.value.value.number} (review ${thing}).`,
							requestId: `pr.reviews:${thing}:tour:${Date.now()}`,
						},
						ctx,
					);
					return null;
				},
				here: async ({ view }, ctx) => {
					const principal = ctx.principal;
					if (principal?.kind !== "person") throw invalid("args", "Only a person reports a view.");
					await checkView(view, ctx);
					const name = "name" in principal && typeof principal.name === "string" ? principal.name : "";
					await store.report(
						{ review: thing, key: callerKey, entry: { name: name.slice(0, 200), at: Date.now(), view } },
						ctx,
					);
					return null;
				},
				pr: () => pr.value,
				files: () => files.value,
				source: () => source.value,
				ready: () => ready.value,
				status: () => status.value,
				overview: () => overview.value,
				stored: () =>
					self.derive([stored.value, ready.value, files.value], ([count, done, list]) =>
						done && count === 0 ? list.length : count,
					),
				tourWriting: () => self.derive([tourMore.value, tour.value], ([more, stops]) => more && stops.length > 0),
				canSend: () => self.derive([session.value], ([id]) => id !== ""),
				you: () => self.derive([maker.value], () => callerKey),
				madeByYou: () => self.derive([maker.value], ([key]) => key !== "" && key === callerKey),
				load: async (ctx) => {
					const now = status.value.value;
					if (now.kind === "ready" || now.kind === "duplicate") return now;
					if (maker.value.value === "" || maker.value.value !== callerKey)
						throw invalid(
							"args",
							"Only who made this review loads it: the make chose what to read, and their right to the machine reads it.",
						);
					// A load cancelled with its caller (a page closed) leaves the review loading; a joiner then starts its own.
					for (;;) {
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
									header: async (read, at) => {
										await pr.update(() => read, at);
									},
									write: async ({ pr: read, files: list, source: from, settings: chosen }, at) => {
										paths = undefined;
										await settings.update(() => chosen, at);
										await pr.update(() => read, at);
										await files.update(() => list, at);
										await source.update(() => from, at);
									},
									stored: async (count, done, at) => {
										await stored.update(() => count, at);
										if (done) await ready.update(() => true, at);
									},
								},
								ctx,
							).finally(() => loading.delete(thing));
							loading.set(thing, pending);
						}
						try {
							return await pending;
						} catch (error) {
							if (ctx.abortSignal?.aborted) throw error;
							if (loading.get(thing) === pending) loading.delete(thing);
						}
					}
				},
				patch: async ({ path }, ctx) => {
					if (!has(path)) throw invalid("args", `The review has no file ${path}.`);
					return store.read({ review: thing, path }, ctx);
				},
			};
		},
		/** A new review keeps what to read and who made it: only its maker loads it (`load`). */
		making: async ({ thing, input, by, workspace }, ctx) => {
			await Request.start(thing, input, ctx);
			const key =
				by.kind === "person"
					? callerKeyOf({ kind: "person", person: by.person })
					: by.kind === "agent"
						? callerKeyOf({ kind: "agent", session: by.session })
						: "";
			await Maker.start(thing, key, ctx);
			await Session.start(thing, await sessionFor(workspace, by, ctx), ctx);
			await Status.start(thing, { kind: "loading", step: "Waiting to read the pull request…" }, ctx);
		},
		/** Its patches go with it. The things layer may run this again; `clear` is safe to repeat. */
		deleted: async (thing, ctx) => {
			await (await ctx.get(PatchesStore, {})).forget({ review: thing }, ctx);
		},
	});
}

/** The session a review made in `workspace` by `by` sends comments to: the agents' own, or `workspace` if a session. */
async function sessionFor(
	workspace: WorkspaceId,
	by: { readonly kind: string; readonly session?: SessionId },
	ctx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	if (by.kind === "agent" && by.session !== undefined) return by.session;
	try {
		const place = await ctx.get(WorkspaceKindOf, { workspace });
		return place.kind.value === SessionWorkspace.name ? workspace : "";
	} catch {
		return "";
	}
}
