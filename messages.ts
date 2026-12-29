// The plugin's texts people read: its ticks' labels, its kind's and view's titles, and the review's words.

import { reviewsPlugin } from "./plugin.ts";

export const messages = reviewsPlugin.messages({
	en: {
		kindTitle: "PR review",
		view: "Review",
		tickRead: "Read",
		tickWrite: "Review",
		loading: "Loading the pull request…",
		files: (count: number) => (count === 1 ? "1 file" : `${count} files`),
		hiddenFiles: (count: number) => (count === 1 ? "1 hidden file" : `${count} hidden files`),
		hiddenReason: (reason: string) =>
			({ test: "test", lockfile: "lockfile", generated: "generated", asset: "asset", rule: "your rule" })[reason] ??
			reason,
		show: "Show",
		hide: "Hide",
		cut: "The patch is incomplete: GitHub or the size limit cut it. Read the rest at the head commit.",
		noPatch: "No text changes.",
		binary: "Binary file: no text diff.",
		renamedOnly: "Renamed without changes.",
		large: (lines: number) => `${lines} changed lines: collapsed.`,
		bigPatch: "This patch is large and is drawn only when asked.",
		drawDiff: "Show diff",
		patchLoading: "Loading the diff…",
		collapse: "Collapse",
		expand: "Expand",
		unified: "Unified",
		split: "Split",
		layout: "Layout",
		openOnGitHub: "Open on GitHub",
		draft: "Draft",
		by: (author: string) => `by ${author}`,
		statusAdded: "Added",
		statusModified: "Modified",
		statusDeleted: "Deleted",
		statusRenamed: "Renamed",
		statusCopied: "Copied",
		hiddenHint: "Hidden by the filter. Open one to read its diff.",
		failed: (words: string) => `The diff could not be read: ${words}`,
		previousStop: "Previous stop",
		nextStop: "Next stop",
		stops: (count: number) => (count === 1 ? "1 stop" : `${count} stops`),
		stopOf: (at: number, count: number) => `Stop ${at} of ${count}`,
		startTour: "Start the walkthrough",
	},
});
