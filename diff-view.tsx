// One file's diff drawn (`DiffBody`): unified (old and new numbers in the gutter) or split (old left, new right, changed
// lines paired), each side colored as one text with the page's code colors where its lines show (`useCodeColors`), the
// changed words of a changed pair marked. Rows go through `CodeLines`, which colors only the blocks on screen. Every
// line element carries the numbers it shows (`data-line-old`, `data-line-new`) and its code `data-code`, so a later step
// finds a line and a column. Adapted from Pi Roam's plugins/vcs (`diff-lines.tsx`; MIT, Earendil Inc.;
// THIRD_PARTY_NOTICES.md).

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { CodeLines, type ShownLines, useCodeColors } from "@earendil-works/pi-roam/v1/web";
import { type CSSProperties, memo, useCallback, useMemo, useState } from "react";
import type { HighlightRecord, NoteRecord } from "./contract.ts";
import {
	changedWords,
	type HunkRow,
	type LineRow,
	type Mark,
	type Patch,
	pieces,
	type Ranges,
	type SplitRow,
	splitRows,
	type Token,
} from "./lines.ts";
import type { Layout } from "./page.ts";
import styles from "./review.module.css";

type Side = "old" | "new";

/** The tokens of a line on a side, once colored. */
type TokensOf = (row: LineRow, side: Side) => readonly Token[] | undefined;

/** A file's rows drawn in `layout`, colored as `language`. */
export const DiffBody = memo(function DiffBody({
	patch,
	language,
	layout,
	highlights = NONE,
	notes = NO_NOTES,
}: {
	readonly patch: Patch;
	readonly language: string | undefined;
	readonly layout: Layout;
	/** This file's highlights, drawn on their columns. */
	readonly highlights?: readonly HighlightRecord[];
	/** This file's notes, drawn under their anchor's last line. */
	readonly notes?: readonly NoteRecord[];
}) {
	const { rows } = patch;
	const marksAt = useMemo(() => {
		const found = new Map<string, Mark[]>();
		for (const each of highlights) {
			const key = `${each.side}:${each.line}`;
			found.set(key, [...(found.get(key) ?? []), { start: each.start, end: each.end, tone: each.tone }]);
		}
		return found;
	}, [highlights]);
	const notesAt = useMemo(() => {
		const found = new Map<string, NoteRecord[]>();
		for (const note of notes) {
			const key = `${note.anchor.side}:${note.anchor.endLine ?? note.anchor.line}`;
			found.set(key, [...(found.get(key) ?? []), note]);
		}
		return found;
	}, [notes]);
	const words = useMemo(() => changedWords(rows), [rows]);
	const split = useMemo(() => (layout === "split" ? splitRows(rows) : undefined), [rows, layout]);
	const count = split?.length ?? rows.length;
	const lines = useMemo(() => new Array<string>(count).fill(""), [count]);
	const [shown, setShown] = useState<ShownLines>();
	const oldCode = useMemo(() => patch.old.join("\n"), [patch]);
	const newCode = useMemo(() => patch.new.join("\n"), [patch]);
	const oldColors = useCodeColors(oldCode, language, shownOnSide(rows, split, "oldIndex", shown));
	const newColors = useCodeColors(newCode, language, shownOnSide(rows, split, "newIndex", shown));
	const tokensOf = useCallback<TokensOf>(
		(row, side) => {
			const colors = side === "old" ? oldColors : newColors;
			const index = side === "old" ? row.oldIndex : row.newIndex;
			return index === undefined ? undefined : colors.lines[index - colors.from];
		},
		[oldColors, newColors],
	);
	const line = useCallback(
		(index: number) => {
			if (split === undefined) {
				const each = rows[index]!;
				if (each.kind === "hunk") return <Hunk row={each} />;
				return (
					<>
						<UnifiedLine marksAt={marksAt} row={each} tokensOf={tokensOf} words={words.get(index)} />
						<Notes notes={notesUnder(notesAt, [each])} />
					</>
				);
			}
			const pair = split[index]!;
			const under =
				pair.kind === "pair"
					? notesUnder(
							notesAt,
							[pair.left, pair.right].flatMap((at) => (at === undefined ? [] : [rows[at] as LineRow])),
						)
					: [];
			return (
				<>
					<SplitLine marksAt={marksAt} pair={pair} rows={rows} tokensOf={tokensOf} words={words} />
					<Notes notes={under} />
				</>
			);
		},
		[rows, split, tokensOf, words, marksAt, notesAt],
	);
	const digits = useMemo(() => String(maxLine(rows)).length, [rows]);
	return (
		<div
			className={styles.diff}
			data-layout={layout}
			data-selectable=""
			style={{ "--digits": Math.max(3, digits) } as CSSProperties}
		>
			<CodeLines colors={NO_COLORS} line={line} lines={lines} onShown={setShown} />
		</div>
	);
});

const NO_COLORS = { from: 0, lines: [] };
const NONE: readonly HighlightRecord[] = [];
const NO_NOTES: readonly NoteRecord[] = [];

type MarksAt = ReadonlyMap<string, readonly Mark[]>;

/** The marks of `row` on `side`. */
function marksOf(marksAt: MarksAt, row: LineRow, side: Side): readonly Mark[] | undefined {
	const number = row[side];
	return number === undefined ? undefined : marksAt.get(`${side}:${number}`);
}

/** The notes anchored to end on any of `lines` (either side), each once. */
function notesUnder(notesAt: ReadonlyMap<string, readonly NoteRecord[]>, lines: readonly LineRow[]): NoteRecord[] {
	const found = new Set<NoteRecord>();
	for (const each of lines) {
		for (const note of each.old === undefined ? [] : (notesAt.get(`old:${each.old}`) ?? [])) found.add(note);
		for (const note of each.new === undefined ? [] : (notesAt.get(`new:${each.new}`) ?? [])) found.add(note);
	}
	return [...found];
}

/** Notes drawn under a row: the agent's Markdown, diagrams included. */
function Notes({ notes }: { readonly notes: readonly NoteRecord[] }) {
	if (notes.length === 0) return null;
	return (
		<div className={styles.notes}>
			{notes.map((note) => (
				<div className={styles.note} data-note={note.id} key={note.id}>
					<Markdown text={note.markdown} />
				</div>
			))}
		</div>
	);
}

const SIGN = { same: " ", add: "+", remove: "−" } as const;

function Hunk({ row }: { readonly row: HunkRow }) {
	return (
		<div className={styles.hunk} data-hunk="">
			<span className={styles.hunkRange}>{`@@ −${row.oldStart} +${row.newStart} @@`}</span>
			{row.section === "" ? null : <span className={styles.hunkSection}>{row.section}</span>}
		</div>
	);
}

function UnifiedLine({
	row,
	tokensOf,
	words,
	marksAt,
}: {
	readonly row: LineRow;
	readonly tokensOf: TokensOf;
	readonly words: Ranges | undefined;
	readonly marksAt: MarksAt;
}) {
	const side: Side = row.change === "remove" ? "old" : "new";
	const marks = marksOf(marksAt, row, side) ?? (row.change === "same" ? marksOf(marksAt, row, "old") : undefined);
	return (
		<div className={styles.row} data-change={row.change} data-line-new={row.new} data-line-old={row.old}>
			<LineNumber value={row.old} />
			<LineNumber value={row.new} />
			<span aria-hidden="true" className={styles.sign}>
				{SIGN[row.change]}
			</span>
			<Code marks={marks} row={row} tokens={tokensOf(row, side)} words={words} />
		</div>
	);
}

function SplitLine({
	pair,
	rows,
	tokensOf,
	words,
	marksAt,
}: {
	readonly pair: SplitRow;
	readonly rows: readonly (HunkRow | LineRow)[];
	readonly tokensOf: TokensOf;
	readonly words: ReadonlyMap<number, Ranges>;
	readonly marksAt: MarksAt;
}) {
	if (pair.kind === "hunk") return <Hunk row={rows[pair.row] as HunkRow} />;
	const half = (index: number | undefined, side: Side) => {
		const row = index === undefined ? undefined : (rows[index] as LineRow);
		if (row === undefined) return <div className={styles.half} data-change="empty" />;
		const number = row[side];
		return (
			<div
				className={styles.half}
				data-change={row.change}
				data-side={side}
				{...(side === "old" ? { "data-line-old": number } : { "data-line-new": number })}
			>
				<LineNumber value={number} />
				<span aria-hidden="true" className={styles.sign}>
					{SIGN[row.change]}
				</span>
				<Code
					marks={marksOf(marksAt, row, side)}
					row={row}
					tokens={tokensOf(row, side)}
					words={pair.left === pair.right ? undefined : words.get(index!)}
				/>
			</div>
		);
	};
	return (
		<div className={styles.pair}>
			{half(pair.left, "old")}
			{half(pair.right, "new")}
		</div>
	);
}

function LineNumber({ value }: { readonly value: number | undefined }) {
	return (
		<span aria-hidden="true" className={styles.number}>
			{value}
		</span>
	);
}

function Code({
	row,
	tokens,
	words,
	marks,
}: {
	readonly row: LineRow;
	readonly tokens: readonly Token[] | undefined;
	readonly words: Ranges | undefined;
	readonly marks: readonly Mark[] | undefined;
}) {
	const parts = useMemo(() => pieces(row.text, tokens, words, marks), [row.text, tokens, words, marks]);
	return (
		<span className={styles.code} data-code="">
			{parts.map((part) => {
				const style = part.color === undefined ? undefined : { color: part.color };
				if (part.tone !== undefined)
					return (
						<mark
							className={styles.highlight}
							data-tone={part.tone}
							data-word={part.word || undefined}
							key={part.at}
							style={style}
						>
							{part.text}
						</mark>
					);
				return part.word ? (
					<mark className={styles.word} key={part.at} style={style}>
						{part.text}
					</mark>
				) : (
					<span key={part.at} style={style}>
						{part.text}
					</span>
				);
			})}
			{row.noNewline ? <span className={styles.noNewline} title="No newline at end of file" /> : null}
		</span>
	);
}

/** The lines of a side's code that the drawn rows `shown` hold, for that side's colors. */
function shownOnSide(
	rows: readonly (HunkRow | LineRow)[],
	split: readonly SplitRow[] | undefined,
	key: "oldIndex" | "newIndex",
	shown: ShownLines | undefined,
): ShownLines | undefined {
	if (shown === undefined) return undefined;
	let from = Number.POSITIVE_INFINITY;
	let to = 0;
	const take = (index: number | undefined) => {
		const each = index === undefined ? undefined : rows[index];
		if (each?.kind !== "line") return;
		const at = each[key];
		if (at === undefined) return;
		from = Math.min(from, at);
		to = Math.max(to, at + 1);
	};
	const end = Math.min(shown.to, split?.length ?? rows.length);
	for (let drawn = shown.from; drawn < end; drawn++) {
		if (split === undefined) take(drawn);
		else {
			const pair = split[drawn]!;
			if (pair.kind === "pair") {
				take(pair.left);
				take(pair.right);
			}
		}
	}
	return from === Number.POSITIVE_INFINITY ? { from: 0, to: 0 } : { from, to };
}

/** The largest line number in `rows`, on either side. */
function maxLine(rows: readonly (HunkRow | LineRow)[]): number {
	let max = 0;
	for (const each of rows) if (each.kind === "line") max = Math.max(max, each.old ?? 0, each.new ?? 0);
	return max;
}
