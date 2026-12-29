// The review kind (`pr.reviews.review`): one GitHub pull request at pinned commits, its changed files with the noise
// filter's verdict on each, and their patches. Read sees it; Write (the agents that open it) stores its patches. Data
// only: every facet imports it.

import {
	arr,
	bool,
	editor,
	type IdOf,
	int,
	map,
	method,
	obj,
	oneOf,
	opt,
	participant,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { SettingsSchema } from "./config.ts";
import { messages } from "./messages.ts";
import { reviewsPlugin } from "./plugin.ts";

/** A review's one view (`pr.reviews.review`). */
export const ReviewView = reviewsPlugin.view("review");

const Sha = str({ min: 40, max: 64, pattern: "^[0-9a-f]+$" });

/** A path in the repository. */
export const RepoPath = str({ min: 1, max: 4096 });

/** The pull request a review reads, at pinned commits. */
export const PullRequestSchema = obj({
	repo: str({ min: 3, max: 200 }),
	number: int({ min: 1 }),
	title: str({ max: 1000 }),
	url: str({ max: 500 }),
	author: str({ max: 100 }),
	body: str({ max: 65_536 }),
	draft: bool(),
	baseRef: str({ max: 500 }),
	headRef: str({ max: 500 }),
	baseSha: Sha,
	headSha: Sha,
	mergeBase: Sha,
});
export type PullRequestRecord = Static<typeof PullRequestSchema>;

/** Why the filter hides a file. */
export const HiddenReasonSchema = oneOf("test", "lockfile", "generated", "asset", "rule");

/** One changed file: how it changed, its line counts, and why it is hidden (none: shown). */
export const ReviewFileSchema = obj({
	path: RepoPath,
	previous: opt(RepoPath),
	status: oneOf("added", "modified", "deleted", "renamed", "copied"),
	additions: int({ min: 0 }),
	deletions: int({ min: 0 }),
	binary: bool(),
	hidden: opt(HiddenReasonSchema),
});
export type ReviewFileRecord = Static<typeof ReviewFileSchema>;

/** At most this many files in a review (GitHub's files API lists at most 3,000). */
export const FILES_MAX = 10_000;

/** At most this many characters of patches in one review, all files together. */
export const PATCHES_MAX = 64 * 1024 * 1024;

/** A file's patch is cut at a line past this many characters. */
export const PATCH_MAX = 1024 * 1024;

/** One file's patch: its unified diff, cut at `PATCH_MAX` (`cut`). */
export const PatchSchema = obj({ text: str(), cut: bool() });
export type PatchRecord = Static<typeof PatchSchema>;

/** Patches of a review's files, by path. */
export const PatchList = arr(obj({ path: RepoPath, patch: PatchSchema }));

/** Where a review's diff came from: a checkout on the machine, or GitHub. */
export const SourceSchema = oneOf("git", "github");

/**
 * What a review is made with: the PR (a URL, `owner/repo#n`, or a number in the folder's repository), and where to
 * read it: a machine (none: the place's This device) and a folder on it (none: the place's folder there).
 */
export const ReviewInput = obj({
	pr: str({ min: 1, max: 500 }),
	machine: opt(str({ min: 1, max: 200 })),
	folder: opt(str({ min: 1, max: 4096 })),
});
export type ReviewInputRecord = Static<typeof ReviewInput>;

/**
 * How a review stands: loading (`step` says what it does now), ready, failed (`error`: why, in words), or a duplicate of
 * review `of` (the same PR at the same head, already in the place). `notes`: what the reader should know (a fallback
 * to GitHub, and why).
 */
export const StatusSchema = obj({
	kind: oneOf("loading", "ready", "failed", "duplicate"),
	/** How far a load is: the PR's header is stored (`header`), its files too (`files`); patches follow (`stored`). */
	stage: opt(oneOf("header", "files")),
	step: opt(str({ max: 200 })),
	error: opt(str({ max: 4000 })),
	of: opt(str({ max: 200 })),
	notes: opt(arr(str({ max: 1000 }), { max: 10 })),
});
export type StatusRecord = Static<typeof StatusSchema>;

/** A side of a diff: the merge base's file (`old`) or the head's (`new`). */
export const SideSchema = oneOf("old", "new");

/** Lines `line` to `endLine` (both included; one line without it) of a file's side in the review's patch. */
export const AnchorSchema = obj({
	path: RepoPath,
	side: SideSchema,
	line: int({ min: 1 }),
	endLine: opt(int({ min: 1 })),
});
export type AnchorRecord = Static<typeof AnchorSchema>;

/** How a highlight reads: what the stop is about, a risk, or context. */
export const ToneSchema = oneOf("focus", "risk", "info");

/** Columns `start` to `end` (0-based UTF-16, `end` excluded) of one line of a file's side. */
export const HighlightSchema = obj({
	path: RepoPath,
	side: SideSchema,
	line: int({ min: 1 }),
	start: int({ min: 0 }),
	end: int({ min: 1 }),
	tone: ToneSchema,
});
export type HighlightRecord = Static<typeof HighlightSchema>;

/** A stop of the walkthrough: a title, where it is (none: a stop that only explains), its highlights, a note. */
export const StopSchema = obj({
	title: str({ min: 1, max: 200 }),
	anchor: opt(AnchorSchema),
	highlights: arr(HighlightSchema, { max: 6 }),
	note: opt(str({ max: 16_384 })),
});
export type StopRecord = Static<typeof StopSchema>;

/** At most this many stops in a walkthrough. */
export const STOPS_MAX = 40;

/** Where the agent points the person now: a stop (0-based) or an anchor, its highlights; `seq` rises with each `go`. */
export const FocusSchema = obj({
	seq: int({ min: 0 }),
	stop: opt(int({ min: 0 })),
	anchor: opt(AnchorSchema),
	highlights: arr(HighlightSchema, { max: 40 }),
});
export type FocusRecord = Static<typeof FocusSchema>;

/** An agent's note under lines: Markdown (Mermaid diagrams draw). */
export const NoteSchema = obj({
	id: str({ min: 1, max: 40 }),
	anchor: AnchorSchema,
	markdown: str({ min: 1, max: 16_384 }),
	/** What kind of finding it is: a risk, context, or what to look at (none: a plain note). */
	tone: opt(ToneSchema),
});
export type NoteRecord = Static<typeof NoteSchema>;

/** At most this many notes in a review. */
export const NOTES_MAX = 100;

/** What a person selected: lines of one side, with columns and the text when it is within one line. */
export const SelectionSchema = obj({
	path: RepoPath,
	side: SideSchema,
	line: int({ min: 1 }),
	endLine: int({ min: 1 }),
	start: opt(int({ min: 0 })),
	end: opt(int({ min: 0 })),
	text: str({ max: 2000 }),
});
export type SelectionRecord = Static<typeof SelectionSchema>;

/** A person's live view: the file and lines on screen, the selection, the stop they are at. */
export const ViewSchema = obj({
	path: opt(RepoPath),
	side: opt(SideSchema),
	from: opt(int({ min: 1 })),
	to: opt(int({ min: 1 })),
	selection: opt(SelectionSchema),
	stop: opt(int({ min: 0 })),
});
export type ViewRecord = Static<typeof ViewSchema>;

/** A person's view as kept: their name and when they last reported it. */
export const PersonViewSchema = obj({ name: str({ max: 200 }), at: int({ min: 0 }), view: ViewSchema });
export type PersonViewRecord = Static<typeof PersonViewSchema>;

/** A person's mark: lines of one side, columns within one line, the text marked (bounded); `by` is the person's key. */
export const MarkSchema = obj({
	id: str({ min: 1, max: 40 }),
	by: str({ max: 200 }),
	name: str({ max: 200 }),
	at: int({ min: 0 }),
	path: RepoPath,
	side: SideSchema,
	line: int({ min: 1 }),
	endLine: int({ min: 1 }),
	start: opt(int({ min: 0 })),
	end: opt(int({ min: 0 })),
	text: str({ max: 2000 }),
});
export type MarkRecord = Static<typeof MarkSchema>;

/** At most this many marks per person in a review: a new one past it drops the oldest. */
export const MARKS_PER_PERSON = 100;

/** A selection in a review, as a mention names it for the agent: the review, the lines, the columns, the text. */
export const SelectionSubject = obj({
	review: str({ min: 1, max: 200 }),
	workspace: str({ min: 1, max: 200 }),
	path: RepoPath,
	side: SideSchema,
	line: int({ min: 1 }),
	endLine: int({ min: 1 }),
	start: opt(int({ min: 0 })),
	end: opt(int({ min: 0 })),
	text: str({ max: 2000 }),
});
export type SelectionSubject = Static<typeof SelectionSubject>;

/** A selection of a review mentioned in a message ("why is @x.go:52 here?"); the agent reads where and what. */
export const SelectionMention = defineMentionType(reviewsPlugin.id("selection"), SelectionSubject);

/** Who wrote a comment: a person or the session's agents, by name; `key` is the writer's caller key. */
export const CommentAuthorSchema = obj({
	kind: oneOf("person", "agent"),
	name: str({ max: 200 }),
	key: str({ max: 200 }),
});

/**
 * A comment: a thread's first comment (`thread` empty) on lines of one side with their text quoted, or a reply in
 * thread `thread`. A person's comment is a draft until they send their drafts; an agent's is sent at once. A thread is
 * resolved as a whole (its first comment's state).
 */
export const CommentSchema = obj({
	id: str({ min: 1, max: 40 }),
	thread: str({ max: 40 }),
	path: RepoPath,
	side: SideSchema,
	line: int({ min: 1 }),
	endLine: int({ min: 1 }),
	quote: str({ max: 2000 }),
	body: str({ min: 1, max: 4000 }),
	author: CommentAuthorSchema,
	state: oneOf("draft", "sent", "resolved"),
	at: int({ min: 0 }),
});
export type CommentRecord = Static<typeof CommentSchema>;

/** At most this many comments in a review, all authors together, and per author. */
export const COMMENTS_MAX = 1000;
export const COMMENTS_PER_AUTHOR = 200;

/** A review: the PR, its files, and whether every patch is stored. */
export const ReviewKind = reviewsPlugin.thing("review", {
	version: 1,
	make: { atLeast: editor },
	input: ReviewInput,
	state: {
		pr: PullRequestSchema,
		files: arr(ReviewFileSchema),
		source: SourceSchema,
		ready: bool(),
		status: StatusSchema,
		/** Whether the caller made the review: only its maker loads it, with the maker's own right to the machine. */
		madeByYou: bool(),
		/** The agent's overview of the PR: a short summary, maybe a Mermaid diagram or a trace (empty: none yet). */
		overview: str(),
		/** How many of the files (in their order) have their patch stored: their diffs can be read. */
		stored: int(),
		/** Whether the agent is writing the walkthrough: before its first stop, or while it said more stops come. */
		tourWriting: bool(),
		/** Whether Send has a session to deliver comments to (the review was made in or by one). */
		canSend: bool(),
		/** The caller's key, as comments and marks name their authors (`by`, `author.key`). */
		you: str(),
		tour: arr(StopSchema),
		focus: FocusSchema,
		notes: arr(NoteSchema),
		people: map(PersonViewSchema),
		settings: SettingsSchema,
		marks: arr(MarkSchema),
		comments: arr(CommentSchema),
	},
	methods: {
		/** File `path`'s patch; refused for a path the review has not, or whose patch is not stored yet. */
		patch: method(obj({ path: RepoPath }), PatchSchema),
		/**
		 * Reads the PR on the machine as the caller (a person needs Use there, an agent Work), stores its files and
		 * patches, and answers how the review stands; a load under way is joined, a ready review answered at once.
		 * Refused for anyone but the review's maker: the make chose what to read, the maker's rights read it.
		 */
		load: method(undefined, StatusSchema),
		/**
		 * Writes the walkthrough, replacing it (or adding `stops` after it: `append`); `more`: more stops follow, the person
		 * may start at stop 1 meanwhile. Refused for an anchor or highlight outside the review's lines.
		 */
		setTour: method(obj({ stops: arr(StopSchema, { max: STOPS_MAX }), append: opt(bool()), more: opt(bool()) })),
		/** Points the person at stop `stop`, or at `anchor` with `highlights`; answers the focus's new `seq`. */
		go: method(
			obj({
				stop: opt(int({ min: 0 })),
				anchor: opt(AnchorSchema),
				highlights: opt(arr(HighlightSchema, { max: 40 })),
			}),
			int(),
		),
		/** Shows `highlights` without moving the person's view (they replace the focus's highlights). */
		highlight: method(obj({ highlights: arr(HighlightSchema, { max: 40 }) })),
		/** Adds a note (a finding, `tone`) under `anchor` (answers its id), or removes note `remove`. */
		note: method(
			obj({
				anchor: opt(AnchorSchema),
				markdown: opt(str({ min: 1, max: 16_384 })),
				tone: opt(ToneSchema),
				remove: opt(str()),
			}),
			str(),
		),
		/** Writes the overview shown above the diff (empty: removes it). */
		setOverview: method(obj({ markdown: str({ max: 16_384 }) })),
		/** Asks the session's main agent, as the calling person, to walk them through the review. */
		askTour: method(),
		/** The calling person's live view, at most about once a second. */
		here: method(obj({ view: ViewSchema })),
		/** Marks the calling person's selection (answers the mark's id); a person only. */
		mark: method(obj({ selection: SelectionSchema }), str()),
		/** Removes the calling person's mark `id`. */
		unmark: method(obj({ id: str({ min: 1, max: 40 }) })),
		/** A person's draft comment on `anchor`'s lines (answers its id), its lines' text quoted by the server. */
		comment: method(obj({ anchor: AnchorSchema, body: str({ min: 1, max: 4000 }) }), str()),
		/**
		 * A reply in thread `thread` (answers its id): a person's is a draft, the agents' is sent at once. Replying
		 * to a resolved thread opens it again.
		 */
		reply: method(obj({ thread: str({ min: 1, max: 40 }), body: str({ min: 1, max: 4000 }) }), str()),
		/** Removes the calling person's draft `id`. */
		dropDraft: method(obj({ id: str({ min: 1, max: 40 }) })),
		/**
		 * Removes comment `id`, the caller's own; a thread's first comment with others' replies stays as a "deleted" stub,
		 * so their words keep their place.
		 */
		removeComment: method(obj({ id: str({ min: 1, max: 40 }) })),
		/**
		 * Sends the calling person's drafts to the session's main agent as one message (the review must be in a
		 * session, and the person may send there); answers how many went.
		 */
		send: method(undefined, int()),
		/** Marks thread `thread` resolved (or open again: `open`). */
		resolve: method(obj({ thread: str({ min: 1, max: 40 }), open: opt(bool()) })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: [
				"pr",
				"files",
				"source",
				"ready",
				"status",
				"madeByYou",
				"you",
				"canSend",
				"stored",
				"overview",
				"tourWriting",
				"patch",
				"tour",
				"focus",
				"notes",
				"people",
				"here",
				"settings",
				"marks",
				"comments",
			],
			atLeast: viewer,
		},
		write: {
			label: messages.message("tickWrite"),
			gives: [
				"read",
				"load",
				"setTour",
				"go",
				"highlight",
				"note",
				"setOverview",
				"askTour",
				"mark",
				"unmark",
				"comment",
				"reply",
				"dropDraft",
				"removeComment",
				"send",
				"resolve",
			],
			atLeast: participant,
		},
	},
});

export type ReviewId = IdOf<typeof ReviewKind>;
export const ReviewId = str<ReviewId>();
