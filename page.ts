// The plugin's page state (page slots, `pi:page` "page slots"): the diff layout a person chose, kept in their browser
// for every review, and the line a review's view should bring into sight (what the walkthrough's `go` sets later).

import { oneOf } from "@earendil-works/pi-roam/v1";
import { plugin } from "@earendil-works/pi-roam/v1/web";
import type { SelectionSubject } from "./contract.ts";

/** The maker of the plugin's names on the page. */
export const reviewsWeb = plugin("pr.reviews");

/** How a diff is laid out. */
export type Layout = "unified" | "split";

/** The person's layout for every review (the view draws unified where it is too narrow for split). */
export const DiffLayout = reviewsWeb.pageSlot<Layout>("layout", {
	initial: "unified",
	stored: { version: 1, schema: oneOf("unified", "split") },
});

/** A line of a review's file, on one side. */
export type LineTarget = { readonly path: string; readonly side: "old" | "new"; readonly line: number };

/** The line a review's view brings into sight, by review id; `seq` rises with each request. */
export const LineRequest = reviewsWeb.pageSlot<(LineTarget & { readonly seq: number }) | null>("line", {
	initial: null,
});

/**
 * An Ask from a review's selection: the composer of the review's session takes the mention once (`seq` it took is
 * kept in `taken`), so a pane's button reaches the chat's composer.
 */
export const AskRequest = reviewsWeb.pageSlot<{
	readonly seq: number;
	readonly workspace: string;
	readonly subject: SelectionSubject;
	readonly label: string;
	readonly taken: boolean;
} | null>("ask", { initial: null });
