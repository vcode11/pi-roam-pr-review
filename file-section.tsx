// One file of a review (`FileSection`): a sticky head (status, path or "old → new", +/− counts, collapse) over its diff.
// The patch is asked once the open section stayed near the screen for a moment, so a long review asks only for what is
// read; a file with many changed lines starts collapsed, and a very large patch is drawn only on request. A request to
// show a line (`target`) opens and loads the section, then scrolls the line to the middle. Adapted from Pi Roam's
// plugins/vcs (`file-section.tsx`; MIT, Earendil Inc.; THIRD_PARTY_NOTICES.md).

import { Button, IconButton, Text } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import { ChevronRightIcon, codeLanguage, ExpandMoreIcon, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { NoteRecord, PatchRecord, ReviewFileRecord } from "./contract.ts";
import { DiffBody, type ShownHighlight, type UnderItem } from "./diff-view.tsx";
import { readPatch } from "./lines.ts";
import { messages } from "./messages.ts";
import type { Layout, LineTarget } from "./page.ts";
import styles from "./review.module.css";

/** Files with more changed lines than this start collapsed. */
export const COLLAPSED_LINES = 1000;

/** A patch longer than this (characters) is parsed and drawn only on request. */
const LARGE_PATCH = 300 * 1024;

/** How long a section stays near the screen before its patch is asked. */
const NEAR_MS = 120;

export type LoadPatch = (path: string, context: Context) => Promise<PatchRecord>;

/** A line to bring into sight, `seq` rising per request. */
export type SectionTarget = LineTarget & { readonly seq: number };

export const FileSection = memo(function FileSection({
	file,
	layout,
	loadPatch,
	target,
	available = true,
	eager = false,
	highlights,
	notes,
	under,
}: {
	readonly file: ReviewFileRecord;
	readonly layout: Layout;
	readonly loadPatch: LoadPatch;
	readonly target: SectionTarget | undefined;
	/** Whether the file's patch is stored yet (a review still loading stores them in turn). */
	readonly available?: boolean;
	/** Load at once, not when near the screen: a section the person opened. */
	readonly eager?: boolean;
	readonly highlights?: readonly ShownHighlight[];
	readonly notes?: readonly NoteRecord[];
	readonly under?: readonly UnderItem[];
}) {
	const { t } = useMessages(messages);
	const changed = file.additions + file.deletions;
	const [open, setOpen] = useState(changed <= COLLAPSED_LINES);
	const [forceLarge, setForceLarge] = useState(false);
	const near = useNear();
	const far = useFar(near.node);
	const bodyHeight = useRef(0);
	const measure = useCallback((node: HTMLDivElement | null) => {
		if (node === null) return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry !== undefined && entry.contentRect.height > 0) bodyHeight.current = entry.contentRect.height;
		});
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	const wanted = available && (eager || near.seen || target !== undefined);
	const patch = usePatch(wanted && open ? file.path : undefined, loadPatch);
	const text = patch.kind === "ready" ? patch.value.text : undefined;
	const large = text !== undefined && text.length > LARGE_PATCH && !forceLarge;
	const parsed = useMemo(() => (text !== undefined && !large ? readPatch(text) : undefined), [text, large]);
	const section = useRef<HTMLElement>(null);
	const nearRef = near.ref;
	const sectionRef = useCallback(
		(node: HTMLElement | null) => {
			section.current = node;
			nearRef(node);
		},
		[nearRef],
	);
	useEffect(() => {
		if (target !== undefined) setOpen(true);
	}, [target]);
	useLayoutEffect(() => {
		if (target === undefined || parsed === undefined) return;
		const found = section.current?.querySelector(`[data-line-${target.side}="${target.line}"]`);
		(found ?? section.current)?.scrollIntoView({ block: found === null ? "start" : "center", behavior: "smooth" });
	}, [target, parsed]);
	const label =
		file.previous === undefined ? (
			<PathText path={file.path} />
		) : (
			<>
				<PathText path={file.previous} />
				<span className={styles.arrow}> → </span>
				<PathText path={file.path} />
			</>
		);
	return (
		<section className={styles.file} data-hidden={file.hidden} data-review-path={file.path} ref={sectionRef}>
			<header className={styles.fileHead}>
				<IconButton
					aria-expanded={open}
					aria-label={open ? t("collapse") : t("expand")}
					className={styles.chevron}
					hierarchy="tertiary"
					onClick={() => setOpen(!open)}
				>
					{open ? <ExpandMoreIcon /> : <ChevronRightIcon />}
				</IconButton>
				<span className={styles.status} data-status={file.status} title={t(STATUS_WORDS[file.status])}>
					{STATUS_LETTERS[file.status]}
				</span>
				<span className={styles.path}>{label}</span>
				<span className={styles.counts}>
					{file.additions > 0 ? <span className={styles.added}>+{file.additions}</span> : null}
					{file.deletions > 0 ? <span className={styles.removed}>−{file.deletions}</span> : null}
				</span>
			</header>
			{open && far && target === undefined && bodyHeight.current > 0 ? (
				<div className={styles.fileBody} style={{ blockSize: `${bodyHeight.current}px` }} />
			) : open ? (
				<div className={styles.fileBody} ref={measure}>
					<Body
						waiting={!available}
						file={file}
						highlights={highlights}
						notes={notes}
						under={under}
						layout={layout}
						large={large}
						onDrawLarge={() => setForceLarge(true)}
						parsed={parsed}
						patch={patch}
					/>
				</div>
			) : changed > COLLAPSED_LINES ? (
				<Text className={styles.note}>{t("large", changed)}</Text>
			) : null}
		</section>
	);
});

function Body({
	waiting,
	file,
	patch,
	parsed,
	large,
	layout,
	onDrawLarge,
	highlights,
	notes,
	under,
}: {
	readonly waiting: boolean;
	readonly file: ReviewFileRecord;
	readonly highlights: readonly ShownHighlight[] | undefined;
	readonly notes: readonly NoteRecord[] | undefined;
	readonly under: readonly UnderItem[] | undefined;
	readonly patch: Loaded & { readonly retry: () => void };
	readonly parsed: ReturnType<typeof readPatch> | undefined;
	readonly large: boolean;
	readonly layout: Layout;
	readonly onDrawLarge: () => void;
}) {
	const { t } = useMessages(messages);
	if (patch.kind === "failed")
		return (
			<div className={styles.largeLine}>
				<Text className={styles.note}>{t("failed", patch.error)}</Text>
				<Button hierarchy="secondary" onClick={patch.retry}>
					{t("retry")}
				</Button>
			</div>
		);
	if (patch.kind === "loading")
		return (
			<div className={styles.placeholder} style={{ minBlockSize: `${placeholderLines(file)}lh` }}>
				{waiting ? <Text className={styles.note}>{t("patchWaiting")}</Text> : null}
			</div>
		);
	if (large)
		return (
			<div className={styles.largeLine}>
				<Text className={styles.note}>{t("bigPatch")}</Text>
				<Button hierarchy="secondary" onClick={onDrawLarge}>
					{t("drawDiff")}
				</Button>
			</div>
		);
	if (parsed === undefined) return null;
	const cut = patch.value.cut ? <Text className={styles.cutNote}>{t("cut")}</Text> : null;
	if (parsed.rows.length === 0) {
		const why = file.binary || parsed.binary ? "binary" : file.status === "renamed" ? "renamedOnly" : "noPatch";
		return (
			<>
				{cut}
				{cut === null ? <Text className={styles.note}>{t(why)}</Text> : null}
			</>
		);
	}
	return (
		<>
			{cut}
			<DiffBody
				highlights={highlights}
				language={codeLanguage(file.path)}
				layout={layout}
				notes={notes}
				patch={parsed}
				under={under}
			/>
		</>
	);
}

/** Lines a section's placeholder holds while its patch loads, so the scroll keeps its place. */
function placeholderLines(file: ReviewFileRecord): number {
	return Math.min(40, Math.max(3, file.additions + file.deletions + 6));
}

/** A path with its folder quiet and its name plain. */
export function PathText({ path }: { readonly path: string }) {
	const cut = path.lastIndexOf("/");
	return (
		<>
			{cut === -1 ? null : <span className={styles.folder}>{path.slice(0, cut + 1)}</span>}
			<span className={styles.name}>{path.slice(cut + 1)}</span>
		</>
	);
}

const STATUS_LETTERS = { added: "A", modified: "M", deleted: "D", renamed: "R", copied: "C" } as const;

const STATUS_WORDS = {
	added: "statusAdded",
	modified: "statusModified",
	deleted: "statusDeleted",
	renamed: "statusRenamed",
	copied: "statusCopied",
} as const;

type Loaded =
	| { readonly kind: "loading" }
	| { readonly kind: "ready"; readonly value: PatchRecord }
	| { readonly kind: "failed"; readonly error: string };

/** The patch of `path` (none asked while `undefined`), asked once; kept when the section closes. */
function usePatch(path: string | undefined, load: LoadPatch): Loaded & { readonly retry: () => void } {
	const action = useAction();
	const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
	const [attempt, setAttempt] = useState(0);
	const asked = useRef(false);
	const retry = useCallback(() => {
		asked.current = false;
		setLoaded({ kind: "loading" });
		setAttempt((count) => count + 1);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt asks again.
	useEffect(() => {
		if (path === undefined || asked.current) return;
		asked.current = true;
		void action
			.overlap((ctx) => load(path, ctx))
			.then((result) => {
				if (result.kind === "done") setLoaded({ kind: "ready", value: result.value });
				else if (result.kind === "failed") {
					asked.current = false;
					setLoaded({ kind: "failed", error: result.error });
				} else asked.current = false;
			});
	}, [path, action, load, attempt]);
	return useMemo(() => ({ ...loaded, retry }), [loaded, retry]);
}

/**
 * Whether the section is more than three screens from the view now: its drawn diff then gives way to a box of its
 * height, so a long review keeps only what is near in the page.
 */
function useFar(node: HTMLElement | null): boolean {
	const [far, setFar] = useState(false);
	useEffect(() => {
		if (node === null) return;
		const observer = new IntersectionObserver((entries) => setFar(!(entries.at(-1)?.isIntersecting ?? true)), {
			root: node.closest("[data-review-screen]"),
			rootMargin: "300% 0px",
		});
		observer.observe(node);
		return () => observer.disconnect();
	}, [node]);
	return far;
}

/** Whether the section stayed within a screen's height of the viewport for `NEAR_MS` once. */
function useNear(): {
	readonly ref: (element: HTMLElement | null) => void;
	readonly seen: boolean;
	readonly node: HTMLElement | null;
} {
	const [seen, setSeen] = useState(false);
	const [node, setNode] = useState<HTMLElement | null>(null);
	const ref = useCallback((element: HTMLElement | null) => setNode(element), []);
	useEffect(() => {
		if (node === null || seen) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const observer = new IntersectionObserver(
			(entries) => {
				const near = entries.at(-1)?.isIntersecting ?? false;
				if (near && timer === undefined) timer = setTimeout(() => setSeen(true), NEAR_MS);
				if (!near && timer !== undefined) {
					clearTimeout(timer);
					timer = undefined;
				}
			},
			{ root: node.closest("[data-review-screen]"), rootMargin: "100% 0px" },
		);
		observer.observe(node);
		return () => {
			observer.disconnect();
			clearTimeout(timer);
		};
	}, [node, seen]);
	return { ref, seen, node };
}
