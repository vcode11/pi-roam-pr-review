// The plugin's page state (page slots, `pi:page` "page slots"): the diff layout a person chose, kept in their browser
// for every review, and the line a review's view should bring into sight (what the walkthrough's `go` sets later).

import { oneOf } from "@earendil-works/pi-roam/v1";
import { plugin } from "@earendil-works/pi-roam/v1/web";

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
