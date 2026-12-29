// Anchors and highlights checked against a review's stored patches: a line must be a row of its side in the file's
// patch, and a highlight's columns must lie within that line's text (UTF-16), so a wrong number fails at once instead
// of showing nothing. Pure: the server and the tests import it.

import { readPatch } from "./lines.ts";

/** A file's lines by side, from its patch: line number → text. */
export type LineIndex = { readonly old: ReadonlyMap<number, string>; readonly new: ReadonlyMap<number, string> };

/** The lines of each side that `patch` shows. */
export function lineIndex(patch: string): LineIndex {
	const old = new Map<number, string>();
	const added = new Map<number, string>();
	for (const row of readPatch(patch).rows) {
		if (row.kind !== "line") continue;
		if (row.old !== undefined) old.set(row.old, row.text);
		if (row.new !== undefined) added.set(row.new, row.text);
	}
	return { old, new: added };
}

type Lines = {
	readonly path: string;
	readonly side: "old" | "new";
	readonly line: number;
	readonly endLine?: number | undefined;
};

/** At most this many lines in one anchor. */
const LINES_MAX = 2000;

/** Why `anchor` is not lines of the patch (each of its lines shown in the diff); none when it is. */
export function anchorProblem(index: LineIndex, anchor: Lines): string | undefined {
	const lines = index[anchor.side];
	const end = anchor.endLine ?? anchor.line;
	if (end < anchor.line) return `${anchor.path}: endLine ${end} is before line ${anchor.line}.`;
	if (end - anchor.line > LINES_MAX) return `${anchor.path}: at most ${LINES_MAX} lines in one anchor.`;
	// Every line, not only the ends: a range across the gap between two hunks names lines the diff doesn't show.
	for (let line = anchor.line; line <= end; line++)
		if (!lines.has(line))
			return `${anchor.path} has no line ${line} on the ${anchor.side} side in the diff; ${nearby(lines, line)}`;
	return undefined;
}

/** Why `highlight` is not within a line of the patch; none when it is. */
export function highlightProblem(
	index: LineIndex,
	highlight: Lines & { readonly start: number; readonly end: number },
): string | undefined {
	const problem = anchorProblem(index, highlight);
	if (problem !== undefined) return problem;
	const text = index[highlight.side].get(highlight.line)!;
	if (highlight.start >= highlight.end)
		return `${highlight.path}:${highlight.line}: start ${highlight.start} must be before end ${highlight.end}.`;
	if (highlight.end > text.length)
		return `${highlight.path}:${highlight.line} (${highlight.side}) has ${text.length} columns; end ${highlight.end} is past it. The line: ${JSON.stringify(text.slice(0, 200))}`;
	return undefined;
}

/** The diff's lines on that side nearest `line`, for a refusal that helps fix the number. */
function nearby(lines: ReadonlyMap<number, string>, line: number): string {
	const numbers = [...lines.keys()]
		.sort((a, b) => Math.abs(a - line) - Math.abs(b - line))
		.slice(0, 6)
		.sort((a, b) => a - b);
	return numbers.length === 0 ? "that side has no lines in the diff." : `nearest lines there: ${numbers.join(", ")}.`;
}
