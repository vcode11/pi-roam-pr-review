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
		cut: "This patch is cut at 1 MiB.",
		noPatch: "No text diff.",
	},
});
