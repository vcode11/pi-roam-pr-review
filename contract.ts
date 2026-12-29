// The review kind (`pr.reviews.review`): one GitHub pull request at pinned commits, its changed files with the noise
// filter's verdict on each, and their patches. Read sees it; Write (the agents that open it) stores its patches. Data
// only: every facet imports it.

import {
	arr,
	bool,
	editor,
	type IdOf,
	int,
	method,
	obj,
	oneOf,
	opt,
	participant,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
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

/** At most this many files in a review. */
export const FILES_MAX = 3000;

/** A file's patch is cut at a line past this many characters. */
export const PATCH_MAX = 1024 * 1024;

/** One file's patch: its unified diff, cut at `PATCH_MAX` (`cut`). */
export const PatchSchema = obj({ text: str(), cut: bool() });
export type PatchRecord = Static<typeof PatchSchema>;

/** Where a review's diff came from: a checkout on the machine, or GitHub. */
export const SourceSchema = oneOf("git", "github");

/** What a review is made with. */
export const ReviewInput = obj({
	pr: PullRequestSchema,
	files: arr(ReviewFileSchema, { max: FILES_MAX }),
	source: SourceSchema,
});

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
	},
	methods: {
		/** File `path`'s patch; refused for a path the review has not, or whose patch is not stored yet. */
		patch: method(obj({ path: RepoPath }), PatchSchema),
		/** Stores patches of the review's files (the agent that opened it, once, in batches). */
		addPatches: method(obj({ patches: arr(obj({ path: RepoPath, patch: PatchSchema })) })),
		/** Marks every patch stored. */
		markReady: method(),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["pr", "files", "source", "ready", "patch"],
			atLeast: viewer,
		},
		write: { label: messages.message("tickWrite"), gives: ["read", "addPatches", "markReady"], atLeast: participant },
	},
});

export type ReviewId = IdOf<typeof ReviewKind>;
export const ReviewId = str<ReviewId>({ min: 1, max: 200 });
