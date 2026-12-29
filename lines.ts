// One file's stored patch read into what the diff view draws: rows (hunk heads and lines with their old and new numbers),
// each side's code in order (a side is colored as one text, so a comment opened on one line colors the next), the
// split layout's pairs, the words a changed line changed, and a line's text cut into colored and marked pieces. Pure:
// the page and the tests import it. Adapted from Pi Roam's plugins/vcs (`patch.ts`, `word-diff.ts`,
// `diff-lines.tsx`; MIT, Earendil Inc.; THIRD_PARTY_NOTICES.md).

/** How a line changed. */
export type Change = "same" | "add" | "remove";

/** A hunk's head. */
export type HunkRow = {
	readonly kind: "hunk";
	readonly oldStart: number;
	readonly newStart: number;
	/** The text after the second `@@`: the enclosing function, as git found it. */
	readonly section: string;
};

/** A line of code: its numbers on the sides it is on, and its index in each side's code. */
export type LineRow = {
	readonly kind: "line";
	readonly change: Change;
	readonly old: number | undefined;
	readonly new: number | undefined;
	readonly text: string;
	readonly oldIndex: number | undefined;
	readonly newIndex: number | undefined;
	/** `\ No newline at end of file` follows it. */
	readonly noNewline: boolean;
};

export type Row = HunkRow | LineRow;

/** A file's patch read: its rows, each side's code, and whether git called it binary. */
export type Patch = {
	readonly rows: readonly Row[];
	readonly old: readonly string[];
	readonly new: readonly string[];
	readonly binary: boolean;
};

const HUNK_HEAD = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/;

/** Reads `text`, one file's unified diff as stored (head lines, then hunks). */
export function readPatch(text: string): Patch {
	const rows: Row[] = [];
	const old: string[] = [];
	const added: string[] = [];
	let binary = false;
	let inHunks = false;
	let oldLine = 0;
	let newLine = 0;
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	for (const line of lines) {
		const head = HUNK_HEAD.exec(line);
		if (head !== null) {
			inHunks = true;
			oldLine = Number(head[1]);
			newLine = Number(head[2]);
			rows.push({ kind: "hunk", oldStart: oldLine, newStart: newLine, section: head[3] ?? "" });
			continue;
		}
		if (!inHunks) {
			if (line.startsWith("Binary files ") || line === "GIT binary patch") binary = true;
			continue;
		}
		if (line.startsWith("\\")) {
			const last = rows.at(-1);
			if (last?.kind === "line") rows[rows.length - 1] = { ...last, noNewline: true };
			continue;
		}
		const sign = line[0];
		const code = line.slice(1);
		if (sign === "+") rows.push(row("add", undefined, newLine++, code, undefined, added.push(code) - 1));
		else if (sign === "-") rows.push(row("remove", oldLine++, undefined, code, old.push(code) - 1, undefined));
		else if (sign === " " || line === "")
			rows.push(row("same", oldLine++, newLine++, code, old.push(code) - 1, added.push(code) - 1));
	}
	return { rows, old, new: added, binary };
}

function row(
	change: Change,
	oldNumber: number | undefined,
	newNumber: number | undefined,
	text: string,
	oldIndex: number | undefined,
	newIndex: number | undefined,
): LineRow {
	return { kind: "line", change, old: oldNumber, new: newNumber, text, oldIndex, newIndex, noNewline: false };
}

/** A row of the split layout: a hunk's head, or a line on the left, the right, or both (row indexes). */
export type SplitRow =
	| { readonly kind: "hunk"; readonly row: number }
	| { readonly kind: "pair"; readonly left: number | undefined; readonly right: number | undefined };

/**
 * `rows` for the split layout: a kept line on both sides; a run of removed lines beside the run of added lines that
 * follows it, line by line, the longer run's rest beside nothing.
 */
export function splitRows(rows: readonly Row[]): SplitRow[] {
	const out: SplitRow[] = [];
	let at = 0;
	while (at < rows.length) {
		const current = rows[at]!;
		if (current.kind === "hunk") {
			out.push({ kind: "hunk", row: at++ });
			continue;
		}
		if (current.change === "same") {
			out.push({ kind: "pair", left: at, right: at });
			at++;
			continue;
		}
		const removed = runOf(rows, at, "remove");
		const added = runOf(rows, at + removed.length, "add");
		for (let i = 0; i < Math.max(removed.length, added.length); i++)
			out.push({ kind: "pair", left: removed[i], right: added[i] });
		at += removed.length + added.length;
	}
	return out;
}

/** The indexes of the rows from `at` that are lines changed as `change`. */
function runOf(rows: readonly Row[], at: number, change: "add" | "remove"): number[] {
	const found: number[] = [];
	for (let i = at; i < rows.length; i++) {
		const each = rows[i]!;
		if (each.kind !== "line" || each.change !== change) break;
		found.push(i);
	}
	return found;
}

/** Ranges `[start, end)` of a line's text, in UTF-16 units. */
export type Ranges = readonly (readonly [number, number])[];

/** At most this many tokens in a line compared word by word. */
const WORD_TOKENS_MAX = 300;

/** Words, runs of white space, and single other characters. */
const WORD_TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;

/**
 * The changed words of the lines that pair in `rows` (as `splitRows` pairs them), by row index. A pair that shares less
 * than half its text is left out: the whole line changed, and marks would only add noise.
 */
export function changedWords(rows: readonly Row[]): ReadonlyMap<number, Ranges> {
	const found = new Map<number, Ranges>();
	for (const pair of splitRows(rows)) {
		if (pair.kind !== "pair" || pair.left === undefined || pair.right === undefined || pair.left === pair.right)
			continue;
		const left = rows[pair.left] as LineRow;
		const right = rows[pair.right] as LineRow;
		const ranges = wordRanges(left.text, right.text);
		if (ranges === undefined) continue;
		found.set(pair.left, ranges[0]);
		found.set(pair.right, ranges[1]);
	}
	return found;
}

/**
 * The changed ranges of `before` and `after`: the common token prefix and suffix are kept, the middle is compared by a
 * longest common subsequence of tokens. None when a line is too long or they share less than half their text.
 */
export function wordRanges(before: string, after: string): readonly [Ranges, Ranges] | undefined {
	if (before === after) return [[], []];
	const a = before.match(WORD_TOKEN) ?? [];
	const b = after.match(WORD_TOKEN) ?? [];
	if (a.length > WORD_TOKENS_MAX || b.length > WORD_TOKENS_MAX) return undefined;
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head++;
	let tail = 0;
	while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
	const keptA = new Array<boolean>(a.length).fill(true);
	const keptB = new Array<boolean>(b.length).fill(true);
	const midA = a.slice(head, a.length - tail);
	const midB = b.slice(head, b.length - tail);
	const common = lcs(midA, midB);
	for (let i = 0; i < midA.length; i++) keptA[head + i] = common.a[i]!;
	for (let j = 0; j < midB.length; j++) keptB[head + j] = common.b[j]!;
	const kept = sharedLength(a, keptA);
	if (kept * 2 < Math.max(before.length, after.length)) return undefined;
	return [changedRanges(a, keptA), changedRanges(b, keptB)];
}

/** Which tokens of `a` and `b` one longest common subsequence keeps. */
function lcs(a: readonly string[], b: readonly string[]): { readonly a: boolean[]; readonly b: boolean[] } {
	const cols = b.length + 1;
	const table = new Uint16Array((a.length + 1) * cols);
	for (let i = 1; i <= a.length; i++)
		for (let j = 1; j <= b.length; j++)
			table[i * cols + j] =
				a[i - 1] === b[j - 1]
					? table[(i - 1) * cols + j - 1]! + 1
					: Math.max(table[(i - 1) * cols + j]!, table[i * cols + j - 1]!);
	const keptA = new Array<boolean>(a.length).fill(false);
	const keptB = new Array<boolean>(b.length).fill(false);
	for (let i = a.length, j = b.length; i > 0 && j > 0; ) {
		if (a[i - 1] === b[j - 1]) {
			keptA[--i] = true;
			keptB[--j] = true;
		} else if (table[(i - 1) * cols + j]! >= table[i * cols + j - 1]!) i--;
		else j--;
	}
	return { a: keptA, b: keptB };
}

function sharedLength(tokens: readonly string[], kept: readonly boolean[]): number {
	let length = 0;
	for (let i = 0; i < tokens.length; i++) if (kept[i]) length += tokens[i]!.length;
	return length;
}

/** The ranges of the tokens not kept; two ranges with only white space between them are one. */
function changedRanges(tokens: readonly string[], kept: readonly boolean[]): Ranges {
	const ranges: [number, number][] = [];
	let offset = 0;
	let pendingSpace: [number, number] | undefined;
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i]!;
		const end = offset + token.length;
		if (!kept[i]) {
			const last = ranges.at(-1);
			if (last !== undefined && (last[1] === offset || pendingSpace?.[0] === last[1])) last[1] = end;
			else ranges.push([offset, end]);
			pendingSpace = undefined;
		} else if (/^\s+$/.test(token) && ranges.at(-1)?.[1] === offset) pendingSpace = [offset, end];
		else pendingSpace = undefined;
		offset = end;
	}
	return ranges.map((range) => trimmedRange(tokens.join(""), range));
}

/** `range` without the white space at its ends, unless it is only white space (an indent changed). */
function trimmedRange(text: string, [start, end]: readonly [number, number]): readonly [number, number] {
	let from = start;
	let to = end;
	while (from < to && /\s/.test(text[from]!)) from++;
	while (to > from && /\s/.test(text[to - 1]!)) to--;
	return from === to ? [start, end] : [from, to];
}

/** A token of colored code: its text and color (none: plain). */
export type Token = { readonly content: string; readonly color?: string | undefined };

/** Columns of a line to mark in a tone (agent highlights, later the person's marks). */
export type Mark = { readonly start: number; readonly end: number; readonly tone: string; readonly id?: string };

/** A run of a line's text with one color, inside a changed word or not, in a mark's tone or none; `at` is its start. */
export type Piece = {
	readonly at: number;
	readonly text: string;
	readonly color: string | undefined;
	readonly word: boolean;
	readonly tone: string | undefined;
	/** The id of the mark whose tone shows, when it has one (a person's mark). */
	readonly mark?: string | undefined;
};

/**
 * `text` cut at its tokens' bounds (one plain token without colors), at `words`' bounds and at `marks`' bounds; where
 * marks overlap, the later one's tone shows.
 */
export function pieces(
	text: string,
	tokens: readonly Token[] | undefined,
	words: Ranges | undefined,
	marks: readonly Mark[] = [],
): Piece[] {
	const source = tokens ?? [{ content: text }];
	const cuts = new Set<number>([0, text.length]);
	let offset = 0;
	for (const token of source) {
		cuts.add(offset);
		offset += token.content.length;
	}
	for (const [start, end] of words ?? []) cuts.add(start).add(end);
	for (const mark of marks)
		cuts.add(Math.max(0, Math.min(text.length, mark.start))).add(Math.max(0, Math.min(text.length, mark.end)));
	const points = [...cuts].filter((point) => point <= text.length).sort((a, b) => a - b);
	const out: Piece[] = [];
	let token = 0;
	let tokenStart = 0;
	for (let i = 0; i + 1 < points.length; i++) {
		const at = points[i]!;
		const end = points[i + 1]!;
		if (at === end) continue;
		while (token < source.length - 1 && tokenStart + source[token]!.content.length <= at) {
			tokenStart += source[token]!.content.length;
			token++;
		}
		const word = (words ?? []).some(([start, stop]) => start <= at && at < stop);
		let shown: Mark | undefined;
		for (const mark of marks) if (mark.start <= at && at < mark.end) shown = mark;
		out.push({
			at,
			text: text.slice(at, end),
			color: source[token]?.color,
			word,
			tone: shown?.tone,
			...(shown?.id === undefined ? {} : { mark: shown.id }),
		});
	}
	return out;
}
