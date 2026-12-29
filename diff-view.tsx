// One file's diff drawn (`DiffBody`): unified (old and new numbers in the gutter) or split (old left, new right, changed
// lines paired), each side colored as one text with the page's code colors where its lines show (`useCodeColors`), the
// changed words of a changed pair marked. Rows go through `CodeLines`, which colors only the blocks on screen. Every
// line element carries the numbers it shows (`data-line-old`, `data-line-new`) and its code `data-code`, so a later step
// finds a line and a column. Adapted from Pi Roam's plugins/vcs (`diff-lines.tsx`; MIT, Earendil Inc.;
// THIRD_PARTY_NOTICES.md).

import { Markdown } from "@earendil-works/elanor-markdown/react";
import {
	type CodeColors,
	CodeLines,
	type ShownLines,
	useCodeColors,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
	type CSSProperties,
	memo,
	type ReactNode,
	useCallback,
	useLayoutEffect,
	useMemo,
	useState,
	useSyncExternalStore,
} from "react";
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
import { messages } from "./messages.ts";
import type { Layout } from "./page.ts";
import styles from "./review.module.css";

type Side = "old" | "new";

const NO_COLORS: CodeColors = { from: 0, lines: [] };

/**
 * Each side's colors as they come, kept outside React's props: a row reads its own tokens from it, so a new window of
 * colors renders only the rows whose tokens changed, never every block of the file.
 */
class ColorStore {
	#colors: { readonly old: CodeColors; readonly new: CodeColors } = { old: NO_COLORS, new: NO_COLORS };
	readonly #listeners = new Set<() => void>();
	readonly subscribe = (listener: () => void) => {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	};
	set(old: CodeColors, added: CodeColors): void {
		this.#colors = { old, new: added };
		for (const listener of this.#listeners) listener();
	}
	/** The tokens of `row` on `side`, once colored. */
	tokens(row: LineRow, side: Side): readonly Token[] | undefined {
		const colors = this.#colors[side];
		const index = side === "old" ? row.oldIndex : row.newIndex;
		return index === undefined ? undefined : colors.lines[index - colors.from];
	}
}

/** Words the rows say to a screen reader and in titles. */
type Labels = { readonly added: string; readonly removed: string; readonly noNewline: string };

/** A file's rows drawn in `layout`, colored as `language`. */
export const DiffBody = memo(function DiffBody({
	patch,
	language,
	layout,
	highlights = NONE,
	notes = NO_NOTES,
	under = NO_UNDER,
}: {
	readonly patch: Patch;
	readonly language: string | undefined;
	readonly layout: Layout;
	/** This file's highlights (the agent's, then the person's marks), drawn on their columns. */
	readonly highlights?: readonly ShownHighlight[];
	/** This file's notes, drawn under their anchor's last line. */
	readonly notes?: readonly NoteRecord[];
	/** More to draw under lines: comment threads and the comment being written. */
	readonly under?: readonly UnderItem[];
}) {
	const { rows } = patch;
	const marksAt = useMemo(() => {
		const found = new Map<string, Mark[]>();
		for (const each of highlights) {
			const key = `${each.side}:${each.line}`;
			found.set(key, [
				...(found.get(key) ?? []),
				{ start: each.start, end: each.end, tone: each.tone, ...(each.id === undefined ? {} : { id: each.id }) },
			]);
		}
		return found;
	}, [highlights]);
	const notesAt = useMemo(() => {
		const found = new Map<string, UnderItem[]>();
		const add = (key: string, item: UnderItem) => found.set(key, [...(found.get(key) ?? []), item]);
		for (const note of notes)
			add(`${note.anchor.side}:${note.anchor.endLine ?? note.anchor.line}`, {
				id: note.id,
				side: note.anchor.side,
				line: note.anchor.endLine ?? note.anchor.line,
				node: (
					<div className={styles.note} data-note={note.id} data-tone={note.tone}>
						<Markdown text={note.markdown} />
					</div>
				),
			});
		for (const item of under) add(`${item.side}:${item.line}`, item);
		return found;
	}, [notes, under]);
	const words = useMemo(() => changedWords(rows), [rows]);
	const split = useMemo(() => (layout === "split" ? splitRows(rows) : undefined), [rows, layout]);
	const count = split?.length ?? rows.length;
	const lines = useMemo(() => new Array<string>(count).fill(""), [count]);
	const [shown, setShown] = useState<ShownLines>();
	const oldCode = useMemo(() => patch.old.join("\n"), [patch]);
	const newCode = useMemo(() => patch.new.join("\n"), [patch]);
	const oldColors = useCodeColors(oldCode, language, shownOnSide(rows, split, "oldIndex", shown));
	const newColors = useCodeColors(newCode, language, shownOnSide(rows, split, "newIndex", shown));
	const [store] = useState(() => new ColorStore());
	useLayoutEffect(() => store.set(oldColors, newColors), [store, oldColors, newColors]);
	const { t } = useMessages(messages);
	const labels = useMemo<Labels>(
		() => ({ added: t("addedLine"), removed: t("removedLine"), noNewline: t("noNewline") }),
		[t],
	);
	const line = useCallback(
		(index: number) => {
			if (split === undefined) {
				const each = rows[index]!;
				if (each.kind === "hunk") return <Hunk row={each} />;
				return (
					<>
						<UnifiedLine labels={labels} marksAt={marksAt} row={each} store={store} words={words.get(index)} />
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
					<SplitLine labels={labels} marksAt={marksAt} pair={pair} rows={rows} store={store} words={words} />
					<Notes notes={under} />
				</>
			);
		},
		[rows, split, store, labels, words, marksAt, notesAt],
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

const NONE: readonly ShownHighlight[] = [];

/** A highlight as the diff draws it: the agent's tones, or a person's mark (`person`, its `id`). */
export type ShownHighlight = Omit<HighlightRecord, "tone"> & { readonly tone: string; readonly id?: string };
const NO_NOTES: readonly NoteRecord[] = [];
const NO_UNDER: readonly UnderItem[] = [];

/** Something drawn under a line of the diff: a note, a comment thread, a comment being written. */
export type UnderItem = {
	readonly id: string;
	readonly side: "old" | "new";
	readonly line: number;
	readonly node: ReactNode;
};

type MarksAt = ReadonlyMap<string, readonly Mark[]>;

/** The marks of `row` on `side`. */
function marksOf(marksAt: MarksAt, row: LineRow, side: Side): readonly Mark[] | undefined {
	const number = row[side];
	return number === undefined ? undefined : marksAt.get(`${side}:${number}`);
}

/** What is drawn under any of `lines` (either side), each once. */
function notesUnder(notesAt: ReadonlyMap<string, readonly UnderItem[]>, lines: readonly LineRow[]): UnderItem[] {
	const found = new Set<UnderItem>();
	for (const each of lines) {
		for (const item of each.old === undefined ? [] : (notesAt.get(`old:${each.old}`) ?? [])) found.add(item);
		for (const item of each.new === undefined ? [] : (notesAt.get(`new:${each.new}`) ?? [])) found.add(item);
	}
	return [...found];
}

/** What is drawn under a row: notes, threads, a comment being written. */
function Notes({ notes }: { readonly notes: readonly UnderItem[] }) {
	if (notes.length === 0) return null;
	return (
		<div className={styles.notes}>
			{notes.map((item) => (
				<div key={item.id}>{item.node}</div>
			))}
		</div>
	);
}

const SIGN = { same: " ", add: "+", remove: "−" } as const;

function Hunk({ row }: { readonly row: HunkRow }) {
	return (
		<div className={styles.hunk} data-hunk="">
			<span className={styles.hunkRange}>{`@@ -${row.oldStart} +${row.newStart} @@`}</span>
			{row.section === "" ? null : <span className={styles.hunkSection}>{row.section}</span>}
		</div>
	);
}

function UnifiedLine({
	row,
	store,
	labels,
	words,
	marksAt,
}: {
	readonly row: LineRow;
	readonly store: ColorStore;
	readonly labels: Labels;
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
			<ChangeWords change={row.change} labels={labels} />
			<Code labels={labels} marks={marks} row={row} side={side} store={store} words={words} />
		</div>
	);
}

function SplitLine({
	pair,
	rows,
	store,
	labels,
	words,
	marksAt,
}: {
	readonly pair: SplitRow;
	readonly rows: readonly (HunkRow | LineRow)[];
	readonly store: ColorStore;
	readonly labels: Labels;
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
				<ChangeWords change={row.change} labels={labels} />
				<Code
					labels={labels}
					marks={marksOf(marksAt, row, side)}
					row={row}
					side={side}
					store={store}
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
	side,
	store,
	labels,
	words,
	marks,
}: {
	readonly row: LineRow;
	readonly side: Side;
	readonly store: ColorStore;
	readonly labels: Labels;
	readonly words: Ranges | undefined;
	readonly marks: readonly Mark[] | undefined;
}) {
	const tokens = useSyncExternalStore(store.subscribe, () => store.tokens(row, side));
	const parts = useMemo(() => pieces(row.text, tokens, words, marks), [row.text, tokens, words, marks]);
	const indent = useMemo(() => indentOf(row.text), [row.text]);
	return (
		<span className={styles.code} data-code="" style={indent}>
			{parts.map((part) => {
				const style = part.color === undefined ? undefined : { color: part.color };
				const space = part.word && part.text.trim() === "" ? "" : undefined;
				if (part.tone !== undefined)
					return (
						<mark
							className={styles.highlight}
							data-space={space}
							data-mark={part.mark}
							data-tone={part.tone}
							data-word={part.word || undefined}
							key={part.at}
							style={style}
						>
							{part.text}
						</mark>
					);
				return part.word ? (
					<mark className={styles.word} data-space={space} key={part.at} style={style}>
						{part.text}
					</mark>
				) : (
					<span key={part.at} style={style}>
						{part.text}
					</span>
				);
			})}
			{row.noNewline ? <span className={styles.noNewline} title={labels.noNewline} /> : null}
		</span>
	);
}

/**
 * What a screen reader says before a changed line: outside the line's code (`data-code`), so a selection's columns
 * count the code alone; absolutely placed, so it takes no cell of the row's grid.
 */
function ChangeWords({ change, labels }: { readonly change: LineRow["change"]; readonly labels: Labels }) {
	if (change === "same") return null;
	return <span className={styles.screenReader}>{change === "add" ? labels.added : labels.removed}</span>;
}

/** A line's leading tabs and spaces, so a wrapped line's next rows hang under its own indent. */
function indentOf(text: string): CSSProperties | undefined {
	let tabs = 0;
	let spaces = 0;
	for (const char of text) {
		if (char === "\t") tabs++;
		else if (char === " ") spaces++;
		else break;
	}
	return { "--tabs": tabs, "--spaces": spaces } as CSSProperties;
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
