// The person's live view of a review, reported to the server (`useLiveView`): the file and lines at the top and bottom
// of the scroll, the selection (lines, and columns and text within one line), and the stop they are at. It reads the
// diff's own attributes (`data-review-path`, `data-line-old`, `data-line-new`, `data-side`, `data-code`), and reports
// at most once a second, only what changed.

import { type Context, reportError } from "@earendil-works/pi-roam/v1";
import { useAction } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useEffect, useEffectEvent, useRef } from "react";
import type { SelectionRecord, ViewRecord } from "./contract.ts";

/** At most one report per this many milliseconds. */
const REPORT_MS = 1000;

/** How much of a selection's text is sent. */
const TEXT_MAX = 2000;

type Report = (view: ViewRecord, context: Context) => Promise<unknown>;

/** Follows the person's view in `root` and reports it through `report` (none: nothing reported). */
export function useLiveView(root: RefObject<HTMLElement | null>, report: Report | undefined, stop: number | undefined) {
	const action = useAction();
	const sent = useRef<string>("");
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const last = useRef(0);
	const send = useEffectEvent(() => {
		const element = root.current;
		if (element === null || report === undefined) return;
		const view = { ...visible(element), ...selected(element), ...(stop === undefined ? {} : { stop }) };
		const text = JSON.stringify(view);
		if (text === sent.current) return;
		sent.current = text;
		last.current = Date.now();
		void action
			.overlap((ctx) => report(view, ctx))
			.then((result) => {
				if (result.kind === "failed") reportError("pr.reviews: the view could not be reported", result.error);
			});
	});
	const schedule = useEffectEvent(() => {
		if (timer.current !== undefined) return;
		const wait = Math.max(0, REPORT_MS - (Date.now() - last.current));
		timer.current = setTimeout(() => {
			timer.current = undefined;
			send();
		}, wait);
	});
	useEffect(() => {
		const element = root.current;
		if (element === null) return;
		const onScroll = () => schedule();
		const onSelection = () => {
			const selection = document.getSelection();
			if (selection === null || selection.rangeCount === 0) return schedule();
			if (element.contains(selection.anchorNode) || sent.current.includes('"selection"')) schedule();
		};
		element.addEventListener("scroll", onScroll, { passive: true });
		document.addEventListener("selectionchange", onSelection);
		schedule();
		return () => {
			element.removeEventListener("scroll", onScroll);
			document.removeEventListener("selectionchange", onSelection);
			clearTimeout(timer.current);
			timer.current = undefined;
		};
	}, [root]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new stop is a change to report.
	useEffect(() => {
		schedule();
	}, [stop]);
}

type Line = { readonly path: string; readonly side: "old" | "new"; readonly line: number; readonly element: Element };

/** The line `element` is in, with its file and side; none outside a diff line. */
export function lineOf(element: Element | null): Line | undefined {
	const row = element?.closest("[data-line-old], [data-line-new]");
	const section = row?.closest("[data-review-path]");
	if (row == null || section == null) return undefined;
	const path = section.getAttribute("data-review-path")!;
	const side =
		(row.getAttribute("data-side") as "old" | "new" | null) ?? (row.hasAttribute("data-line-new") ? "new" : "old");
	const line = Number(row.getAttribute(side === "new" ? "data-line-new" : "data-line-old"));
	return Number.isInteger(line) && line > 0 ? { path, side, line, element: row } : undefined;
}

/** The file and lines between the top and the bottom of `root`'s visible area. */
function visible(root: HTMLElement): Pick<ViewRecord, "path" | "side" | "from" | "to"> {
	const box = root.getBoundingClientRect();
	const x = box.left + Math.min(box.width - 8, 160);
	let top: Line | undefined;
	let bottom: Line | undefined;
	for (let y = box.top + 40; y < box.bottom && top === undefined; y += 16)
		top = lineOf(document.elementFromPoint(x, y));
	for (let y = box.bottom - 4; y > box.top && bottom === undefined; y -= 16)
		bottom = lineOf(document.elementFromPoint(x, y));
	const at = top ?? bottom;
	if (at === undefined) return {};
	const end = bottom !== undefined && bottom.path === at.path && bottom.side === at.side ? bottom.line : at.line;
	return { path: at.path, side: at.side, from: Math.min(at.line, end), to: Math.max(at.line, end) };
}

/** The person's selection inside `root`, as lines of one side (columns and text within one line). */
function selected(root: HTMLElement): { selection?: SelectionRecord } {
	const selection = document.getSelection();
	if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return {};
	const found = selectionOf(root, selection.getRangeAt(0), selection.toString());
	return found === undefined ? {} : { selection: found };
}

/**
 * `range` (its text `said`) inside `root` as lines of one side: columns and text within one line, counted in the line's
 * code alone (`data-code`), so nothing drawn around it shifts them. None outside a diff's lines.
 */
export function selectionOf(root: HTMLElement, range: Range, said: string): SelectionRecord | undefined {
	if (!root.contains(range.commonAncestorContainer)) return undefined;
	const start = lineOf(elementOf(range.startContainer));
	const end = lineOf(elementOf(range.endContainer)) ?? start;
	if (start === undefined || end === undefined || start.path !== end.path) return undefined;
	const text = said.slice(0, TEXT_MAX);
	const record: SelectionRecord = {
		path: start.path,
		side: start.side,
		line: Math.min(start.line, end.side === start.side ? end.line : start.line),
		endLine: Math.max(start.line, end.side === start.side ? end.line : start.line),
		text,
	};
	if (start.element === end.element) {
		const code = start.element.querySelector("[data-code]");
		if (code?.contains(range.startContainer) && code.contains(range.endContainer)) {
			const from = columnOf(code, range.startContainer, range.startOffset);
			const to = columnOf(code, range.endContainer, range.endOffset);
			return { ...record, start: from, end: to, text: code.textContent?.slice(from, to) ?? text };
		}
	}
	return record;
}

function elementOf(node: Node): Element | null {
	return node instanceof Element ? node : node.parentElement;
}

/** The UTF-16 column of (`node`, `offset`) in the line's code element `code`. */
function columnOf(code: Element, node: Node, offset: number): number {
	const before = document.createRange();
	before.setStart(code, 0);
	before.setEnd(node, offset);
	return before.toString().length;
}
