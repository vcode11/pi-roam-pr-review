// A review on the page (`ReviewScreen`): both the session's side tab and the thing's full view. One scroll holds the
// pull request's head (repository and number, title, its link, base → head with short commits, author, draft, the
// layout), every shown file's diff, and the hidden files with their reason, each opening its diff in place. The layout
// is the person's (a stored page slot); split falls back to unified where the view is too narrow for two columns.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { IconButton, Link, SegmentedControl, Text, Tooltip } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	ExpandMoreIcon,
	OpenInNewIcon,
	type ThingViewProps,
	useMessages,
	usePageSlot,
	ViewAgendaIcon,
	ViewColumn2Icon,
} from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HighlightRecord, NoteRecord, ReviewFileRecord, ReviewKind, StopRecord, ViewRecord } from "./contract.ts";
import { FileSection, type LoadPatch, PathText, type SectionTarget } from "./file-section.tsx";
import { useLiveView } from "./live-state.ts";
import { messages } from "./messages.ts";
import { DiffLayout, type Layout, LineRequest } from "./page.ts";
import styles from "./review.module.css";

/** Below this width (CSS pixels) the view draws unified whatever the person chose. */
const SPLIT_MIN_WIDTH = 760;

export type ReviewRead = ["pr", "files", "ready", "tour", "focus", "notes"];

export function ReviewScreen({ held, thing }: ThingViewProps<typeof ReviewKind, ReviewRead>) {
	const { pr, files, ready, tour, focus, notes } = held.data;
	const { t } = useMessages(messages);
	const [chosen, setChosen] = usePageSlot(DiffLayout);
	const [request, setRequest] = usePageSlot(LineRequest, thing);
	const [stop, setStop] = useState<number | undefined>(focus.stop);
	const followed = useRef<number | undefined>(undefined);
	// Follow the agent only when its focus changes (a `go`), never against the person's own scrolling in between.
	useEffect(() => {
		if (followed.current === focus.seq) return;
		followed.current = focus.seq;
		if (focus.seq === 0) return;
		setStop(focus.stop);
		if (focus.anchor !== undefined)
			setRequest({ path: focus.anchor.path, side: focus.anchor.side, line: focus.anchor.line, seq: nextSeq() });
	}, [focus, setRequest]);
	const goToStop = useCallback(
		(index: number) => {
			const found = tour[index];
			if (found === undefined) return;
			setStop(index);
			if (found.anchor !== undefined)
				setRequest({ path: found.anchor.path, side: found.anchor.side, line: found.anchor.line, seq: nextSeq() });
		},
		[tour, setRequest],
	);
	const highlights =
		stop !== undefined && stop !== focus.stop ? (tour[stop]?.highlights ?? NO_HIGHLIGHTS) : focus.highlights;
	const highlightsOf = useMemo(() => groupByPath(highlights, (each) => each.path), [highlights]);
	const notesOf = useMemo(() => groupByPath(notes, (each) => each.anchor.path), [notes]);
	const here = held.can.read?.here;

	const root = useRef<HTMLDivElement>(null);
	const wide = useWide(root, SPLIT_MIN_WIDTH);
	const report = useCallback(
		(view: ViewRecord, context: Context) => (here === undefined ? Promise.resolve(null) : here({ view }, context)),
		[here],
	);
	useLiveView(root, here === undefined ? undefined : report, stop);
	const layout: Layout = wide ? chosen : "unified";
	const shown = useMemo(() => files.filter((file) => file.hidden === undefined), [files]);
	const hidden = useMemo(() => files.filter((file) => file.hidden !== undefined), [files]);
	const [openHidden, setOpenHidden] = useState<ReadonlySet<string>>(new Set());
	const patchOf = held.can.read?.patch;
	const loadPatch = useCallback(
		(path: string, context: Context) => {
			if (patchOf === undefined) throw new Error("no read access");
			return patchOf({ path }, context);
		},
		[patchOf],
	);
	useEffect(() => {
		if (request === null) return;
		const file = files.find((each) => each.path === request.path);
		if (file?.hidden !== undefined) setOpenHidden((before) => new Set(before).add(file.path));
	}, [request, files]);
	const targetOf = (path: string) => (request !== null && request.path === path ? request : undefined);
	const additions = shown.reduce((sum, file) => sum + file.additions, 0);
	const deletions = shown.reduce((sum, file) => sum + file.deletions, 0);
	return (
		<div className={styles.screen} data-tour={tour.length > 0 || undefined} ref={root}>
			<header className={styles.head}>
				<Text className={styles.title}>
					{pr.title}
					<span className={styles.number}> #{pr.number}</span>
					<Link
						aria-label={t("openOnGitHub")}
						className={styles.github}
						href={pr.url}
						rel="noreferrer"
						target="_blank"
						title={t("openOnGitHub")}
					>
						<OpenInNewIcon />
					</Link>
				</Text>
				<div className={styles.meta}>
					<span className={styles.repo}>{pr.repo}</span>
					{pr.draft ? <span className={styles.draft}>{t("draft")}</span> : null}
					{pr.author === "" ? null : <span>{t("by", pr.author)}</span>}
					<span className={styles.refs} title={`${pr.mergeBase} → ${pr.headSha}`}>
						<span className={styles.ref}>{pr.baseRef}</span>
						<code className={styles.sha}>{pr.mergeBase.slice(0, 7)}</code>
						<span className={styles.arrow}>→</span>
						<span className={styles.ref}>{pr.headRef}</span>
						<code className={styles.sha}>{pr.headSha.slice(0, 7)}</code>
					</span>
				</div>
				<div className={styles.toolLine}>
					<span className={styles.summary}>
						{t("files", shown.length)}
						<span className={styles.added}> +{additions}</span>
						<span className={styles.removed}> −{deletions}</span>
						{hidden.length > 0 ? (
							<span className={styles.quiet}> · {t("hiddenFiles", hidden.length)}</span>
						) : null}
					</span>
					{wide ? <LayoutSwitch layout={chosen} onLayout={setChosen} /> : null}
				</div>
				{ready ? null : <Text className={styles.note}>{t("loading")}</Text>}
			</header>
			{tour.length > 0 ? <StopBar onStop={goToStop} stop={stop} stops={tour} /> : null}
			{ready ? (
				<div className={styles.files}>
					{shown.map((file) => (
						<FileSection
							file={file}
							highlights={highlightsOf.get(file.path)}
							key={file.path}
							layout={layout}
							loadPatch={loadPatch}
							notes={notesOf.get(file.path)}
							target={targetOf(file.path)}
						/>
					))}
					{hidden.length > 0 ? (
						<HiddenFiles
							files={hidden}
							highlightsOf={highlightsOf}
							notesOf={notesOf}
							layout={layout}
							loadPatch={loadPatch}
							onToggle={(path) =>
								setOpenHidden((before) => {
									const next = new Set(before);
									if (!next.delete(path)) next.add(path);
									return next;
								})
							}
							open={openHidden}
							targetOf={targetOf}
						/>
					) : null}
				</div>
			) : null}
		</div>
	);
}

function LayoutSwitch({ layout, onLayout }: { readonly layout: Layout; readonly onLayout: (layout: Layout) => void }) {
	const { t } = useMessages(messages);
	return (
		<SegmentedControl.Root<Layout>
			aria-label={t("layout")}
			density="compact"
			onValueChange={([next]) => {
				if (next !== undefined) onLayout(next);
			}}
			value={[layout]}
		>
			{(["unified", "split"] as const).map((each) => (
				<Tooltip.Root key={each}>
					<Tooltip.Trigger
						render={<SegmentedControl.Item aria-label={t(each)} data-review-layout={each} value={each} />}
					>
						{each === "unified" ? <ViewAgendaIcon /> : <ViewColumn2Icon />}
					</Tooltip.Trigger>
					<Tooltip.Portal>
						<Tooltip.Positioner>
							<Tooltip.Popup>{t(each)}</Tooltip.Popup>
						</Tooltip.Positioner>
					</Tooltip.Portal>
				</Tooltip.Root>
			))}
		</SegmentedControl.Root>
	);
}

function HiddenFiles({
	files,
	highlightsOf,
	notesOf,
	open,
	onToggle,
	layout,
	loadPatch,
	targetOf,
}: {
	readonly files: readonly ReviewFileRecord[];
	readonly highlightsOf: ReadonlyMap<string, readonly HighlightRecord[]>;
	readonly notesOf: ReadonlyMap<string, readonly NoteRecord[]>;
	readonly open: ReadonlySet<string>;
	readonly onToggle: (path: string) => void;
	readonly layout: Layout;
	readonly loadPatch: LoadPatch;
	readonly targetOf: (path: string) => SectionTarget | undefined;
}) {
	const { t } = useMessages(messages);
	return (
		<section className={styles.hidden} data-review-hidden="">
			<Text className={styles.hiddenTitle}>{t("hiddenFiles", files.length)}</Text>
			<Text className={styles.quiet}>{t("hiddenHint")}</Text>
			<ul className={styles.hiddenList}>
				{files.map((file) => (
					<li key={file.path}>
						<button
							aria-expanded={open.has(file.path)}
							className={styles.hiddenRow}
							data-review-hidden-path={file.path}
							onClick={() => onToggle(file.path)}
							type="button"
						>
							{open.has(file.path) ? <ExpandMoreIcon /> : <ChevronRightIcon />}
							<span className={styles.path}>
								<PathText path={file.path} />
							</span>
							<span className={styles.reason}>{t("hiddenReason", file.hidden ?? "")}</span>
							<span className={styles.counts}>
								{file.additions > 0 ? <span className={styles.added}>+{file.additions}</span> : null}
								{file.deletions > 0 ? <span className={styles.removed}>−{file.deletions}</span> : null}
							</span>
						</button>
						{open.has(file.path) ? (
							<FileSection
								eager
								file={file}
								highlights={highlightsOf.get(file.path)}
								layout={layout}
								loadPatch={loadPatch}
								notes={notesOf.get(file.path)}
								target={targetOf(file.path)}
							/>
						) : null}
					</li>
				))}
			</ul>
		</section>
	);
}

/** Whether `ref`'s element is at least `min` pixels wide, followed as it resizes. */
function useWide(ref: RefObject<HTMLElement | null>, min: number): boolean {
	const [wide, setWide] = useState(true);
	useEffect(() => {
		const element = ref.current;
		if (element === null) return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry !== undefined) setWide(entry.contentRect.width >= min);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref, min]);
	return wide;
}

const NO_HIGHLIGHTS: readonly HighlightRecord[] = [];

let seqs = 0;

/** A rising number for a line request made on this page. */
function nextSeq(): number {
	seqs += 1;
	return Date.now() * 100 + (seqs % 100);
}

/** `items` grouped by path, each group's array stable while `items` is. */
function groupByPath<T>(items: readonly T[], pathOf: (item: T) => string): ReadonlyMap<string, readonly T[]> {
	const found = new Map<string, T[]>();
	for (const item of items) {
		const path = pathOf(item);
		const group = found.get(path);
		if (group === undefined) found.set(path, [item]);
		else group.push(item);
	}
	return found;
}

/** The walkthrough's bar: the stop the person is at, its title, previous and next, and its note. */
function StopBar({
	stops,
	stop,
	onStop,
}: {
	readonly stops: readonly StopRecord[];
	readonly stop: number | undefined;
	readonly onStop: (stop: number) => void;
}) {
	const { t } = useMessages(messages);
	const current = stop === undefined ? undefined : stops[stop];
	return (
		<>
			<div className={styles.stopLine} data-stop-bar="">
				<IconButton
					aria-label={t("previousStop")}
					disabled={stop === undefined || stop === 0}
					hierarchy="tertiary"
					onClick={() => onStop((stop ?? 1) - 1)}
				>
					<ChevronLeftIcon />
				</IconButton>
				<span className={styles.stopCount}>
					{stop === undefined ? t("stops", stops.length) : t("stopOf", stop + 1, stops.length)}
				</span>
				<IconButton
					aria-label={t("nextStop")}
					disabled={stop !== undefined && stop >= stops.length - 1}
					hierarchy="tertiary"
					onClick={() => onStop(stop === undefined ? 0 : stop + 1)}
				>
					<ChevronRightIcon />
				</IconButton>
				<span className={styles.stopTitle}>{current?.title ?? t("startTour")}</span>
			</div>
			{current?.note === undefined ? null : (
				<div className={styles.stopNote}>
					<Markdown text={current.note} />
				</div>
			)}
		</>
	);
}
