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

/** At most this many files in a review (GitHub's files API lists at most 3,000). */
export const FILES_MAX = 10_000;

/** At most this many characters of patches in one review, all files together. */
export const PATCHES_MAX = 64 * 1024 * 1024;

/** The opening agent's write key: random, 64 hex digits; the review keeps only its SHA-256. */
export const WriteKey = str({ min: 64, max: 64, pattern: "^[0-9a-f]+$" });

/** A file's patch is cut at a line past this many characters. */
export const PATCH_MAX = 1024 * 1024;

/** One file's patch: its unified diff, cut at `PATCH_MAX` (`cut`). */
export const PatchSchema = obj({ text: str(), cut: bool() });
export type PatchRecord = Static<typeof PatchSchema>;

/** Patches of a review's files, by path. */
export const PatchList = arr(obj({ path: RepoPath, patch: PatchSchema }));

/** Where a review's diff came from: a checkout on the machine, or GitHub. */
export const SourceSchema = oneOf("git", "github");

/** What a review is made with. */
export const ReviewInput = obj({
	pr: PullRequestSchema,
	files: arr(ReviewFileSchema, { max: FILES_MAX }),
	source: SourceSchema,
	/** The SHA-256 of the write key of the agent that opens the review: only it stores the patches. */
	writer: WriteKey,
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
		/** Stores patches of the review's files: the opening agent only (`key`), before it is ready, in batches. */
		addPatches: method(obj({ key: WriteKey, patches: PatchList })),
		/** Marks every patch stored: the opening agent only (`key`). */
		markReady: method(obj({ key: WriteKey })),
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
