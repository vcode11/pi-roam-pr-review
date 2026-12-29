// A review on the page (`ReviewScreen`): both the session's side tab and the thing's full view. One scroll holds the
// pull request's head (repository and number, title, its link, base → head with short commits, author, draft, the
// layout), every shown file's diff, and the hidden files with their reason, each opening its diff in place. The layout
// is the person's (a stored page slot); split falls back to unified where the view is too narrow for two columns.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, IconButton, Link, SegmentedControl, Text, Tooltip } from "@earendil-works/elanor-react";
import type { Context, ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	ErrorLine,
	ExpandMoreIcon,
	type Held,
	NotAvailable,
	OpenInNewIcon,
	type ThingViewProps,
	useAction,
	useLinks,
	useMessages,
	usePageSlot,
	useThing,
	useWorkspace,
	ViewAgendaIcon,
	ViewColumn2Icon,
} from "@earendil-works/pi-roam/v1/web";
import {
	type RefObject,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type AnchorRecord,
	type CommentRecord,
	type HighlightRecord,
	type MarkRecord,
	type NoteRecord,
	type ReviewFileRecord,
	type ReviewId,
	ReviewKind,
	type SelectionRecord,
	type StopRecord,
	type ViewRecord,
} from "./contract.ts";
import type { ShownHighlight, UnderItem } from "./diff-view.tsx";
import { FileSection, type LoadPatch, PathText, type SectionTarget } from "./file-section.tsx";
import { selectionOf, useLiveView } from "./live-state.ts";
import { messages } from "./messages.ts";
import { AskRequest, DiffLayout, type Layout, LineRequest } from "./page.ts";
import styles from "./review.module.css";
import { CommentForm, Thread, type ThreadActions } from "./threads.tsx";

/** Below this width (CSS pixels) the view draws unified whatever the person chose. */
const SPLIT_MIN_WIDTH = 760;

/** What the view reads: whether the review is ready; the ready review holds the rest itself. */
export type ReviewRead = ["status", "ready"];

const READY_READ = [
	"pr",
	"files",
	"status",
	"tour",
	"focus",
	"notes",
	"marks",
	"comments",
	"you",
	"canSend",
	"stored",
	"overview",
	"tourWriting",
] as const;

export function ReviewScreen(props: ThingViewProps<typeof ReviewKind, ReviewRead>) {
	const { status, ready } = props.held.data;
	if (status.kind === "ready" && ready) return <ReadyHold thing={props.thing} workspace={props.workspace} />;
	// The header and the files show as soon as they are stored; each diff as its patch is.
	if (status.kind === "loading" && status.stage !== undefined)
		return (
			<>
				<LoadStarter thing={props.thing} workspace={props.workspace} />
				<ReadyHold thing={props.thing} workspace={props.workspace} />
			</>
		);
	return <LoadHold thing={props.thing} workspace={props.workspace} />;
}

/** Starts or rejoins the load for its maker while the review already shows; draws nothing. */
function LoadStarter({ workspace, thing }: { readonly workspace: WorkspaceId; readonly thing: ReviewId }) {
	const hold = useThing(ReviewKind, workspace, thing, LOAD_READ);
	return hold.kind === "ready" ? <AutoLoad held={hold.held} /> : null;
}

function AutoLoad({ held }: { readonly held: Held<(typeof ReviewKind)["contract"], typeof LOAD_READ> }) {
	useAutoLoad(held);
	return null;
}

/** Starts the load once, for the maker only, while the review is loading; a load under way is joined on the server. */
function useAutoLoad(held: Held<(typeof ReviewKind)["contract"], typeof LOAD_READ>) {
	const { status, madeByYou } = held.data;
	const load = madeByYou ? held.can.write?.load : undefined;
	const action = useAction(held);
	const started = useRef(false);
	useEffect(() => {
		if (status.kind !== "loading" || load === undefined || started.current) return;
		started.current = true;
		void action.overlap((ctx) => load(ctx));
	}, [status.kind, load, action]);
	return { load, action, started };
}

const LOAD_READ = ["status", "madeByYou"] as const;

function LoadHold({ workspace, thing }: { readonly workspace: WorkspaceId; readonly thing: ReviewId }) {
	const hold = useThing(ReviewKind, workspace, thing, LOAD_READ);
	switch (hold.kind) {
		case "loading":
			return null;
		case "unavailable":
			return <NotAvailable />;
		case "failed":
			return <ErrorLine text={hold.error} />;
		case "ready":
			return <ReviewLoad held={hold.held} thing={thing} workspace={workspace} />;
	}
}

function ReadyHold({ workspace, thing }: { readonly workspace: WorkspaceId; readonly thing: ReviewId }) {
	const hold = useThing(ReviewKind, workspace, thing, READY_READ);
	switch (hold.kind) {
		case "loading":
			return null;
		case "unavailable":
			return <NotAvailable />;
		case "failed":
			return <ErrorLine text={hold.error} />;
		case "ready":
			return <ReadyReview held={hold.held} thing={thing} workspace={workspace} />;
	}
}

/** A review not ready: its load's progress (started here by a reader who may), its failure with Retry, or a duplicate. */
function ReviewLoad({
	held,
	thing,
	workspace,
}: {
	readonly held: Held<(typeof ReviewKind)["contract"], typeof LOAD_READ>;
	readonly thing: ReviewId;
	readonly workspace: WorkspaceId;
}) {
	const { status, madeByYou } = held.data;
	const { t } = useMessages(messages);
	// Only the maker loads: the make chose what to read, and only the maker's right to the machine may read it.
	const { load, action, started } = useAutoLoad(held);
	const links = useLinks();
	const place = useWorkspace(workspace, NO_READ);
	const remove = place.kind === "ready" ? place.held.can.move?.removeThing : undefined;
	const moved = useRef(false);
	useEffect(() => {
		if (status.kind !== "duplicate" || status.of === undefined || moved.current) return;
		moved.current = true;
		links.open({ kind: "thing", workspace, thing: status.of as ThingId });
		if (remove !== undefined) void action.overlap((ctx) => remove({ thing }, ctx));
	}, [status, links, workspace, thing, remove, action]);
	return (
		<div className={styles.screen}>
			<div className={styles.loadBox} data-review-status={status.kind}>
				{status.kind === "loading" ? (
					<>
						<span aria-hidden="true" className={styles.spinner} />
						<Text>{madeByYou ? (status.step ?? t("loading")) : t("loadingByMaker")}</Text>
						{remove === undefined ? null : (
							<Button hierarchy="tertiary" onClick={() => void action.overlap((ctx) => remove({ thing }, ctx))}>
								{t("removeReview")}
							</Button>
						)}
					</>
				) : status.kind === "failed" ? (
					<>
						<Text className={styles.loadTitle}>{t("loadFailed")}</Text>
						<ErrorLine text={status.error ?? ""} />
						{load === undefined ? null : (
							<Button
								hierarchy="secondary"
								onClick={() => {
									started.current = true;
									void action.overlap((ctx) => load(ctx));
								}}
							>
								{t("retry")}
							</Button>
						)}
					</>
				) : status.kind === "duplicate" ? (
					<>
						<Text>{t("duplicate")}</Text>
						{status.of === undefined ? null : (
							<Button
								hierarchy="secondary"
								onClick={() => links.open({ kind: "thing", workspace, thing: status.of as ThingId })}
							>
								{t("openExisting")}
							</Button>
						)}
					</>
				) : (
					<Text>{t("loading")}</Text>
				)}
			</div>
		</div>
	);
}

const NO_READ = [] as const;

function ReadyReview({
	held,
	thing,
	workspace,
}: {
	readonly held: Held<(typeof ReviewKind)["contract"], typeof READY_READ>;
	readonly thing: ReviewId;
	readonly workspace: WorkspaceId;
}) {
	const { pr, files, tour, focus, notes, status, marks, comments, you, canSend, stored, overview, tourWriting } =
		held.data;
	const loading = status.kind === "loading";
	const order = useMemo(() => new Map(files.map((file, index) => [file.path, index])), [files]);
	const available = (path: string) => (order.get(path) ?? Number.POSITIVE_INFINITY) < stored;
	const { t } = useMessages(messages);
	const [chosen, setChosen] = usePageSlot(DiffLayout);
	const [request, setRequest] = usePageSlot(LineRequest, thing);
	const [stop, setStop] = useState<number | undefined>(focus.stop);
	// The focus the page opened with is old news: follow only the next go.
	const followed = useRef<number | undefined>(focus.seq);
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
	const highlightsOf = useMemo(
		() => groupByPath<ShownHighlight>([...highlights, ...marks.flatMap(markHighlights)], (each) => each.path),
		[highlights, marks],
	);
	const notesOf = useMemo(() => groupByPath(notes, (each) => each.anchor.path), [notes]);
	const here = held.can.read?.here;

	const root = useRef<HTMLDivElement>(null);
	const wide = useWide(root, SPLIT_MIN_WIDTH);
	const report = useCallback(
		(view: ViewRecord, context: Context) => (here === undefined ? Promise.resolve(null) : here({ view }, context)),
		[here],
	);
	useLiveView(root, here === undefined ? undefined : report, stop);
	const action = useAction(held);
	const selection = useSelectionBar(root);
	const [, setAsk] = usePageSlot(AskRequest);
	const mark = held.can.write?.mark;
	const unmark = held.can.write?.unmark;
	const markSelection = useCallback(() => {
		if (selection === undefined || mark === undefined) return;
		void action.overlap((ctx) => mark({ selection: selection.record }, ctx));
		document.getSelection()?.removeAllRanges();
	}, [selection, mark, action]);
	const askSelection = useCallback(() => {
		if (selection === undefined) return;
		const { record } = selection;
		const lines = record.line === record.endLine ? `${record.line}` : `${record.line}-${record.endLine}`;
		const name = record.path.slice(record.path.lastIndexOf("/") + 1);
		setAsk({
			seq: nextSeq(),
			workspace,
			subject: { review: thing, workspace, ...record },
			label: `${name}:${lines}`,
			taken: false,
		});
	}, [selection, setAsk, workspace, thing]);
	const removeMarkAt = useCallback(() => {
		if (unmark === undefined) return;
		const at = selection?.record;
		if (at === undefined) return;
		const found = [...marks]
			.reverse()
			.find(
				(each) =>
					each.path === at.path && each.side === at.side && each.line <= at.endLine && each.endLine >= at.line,
			);
		if (found !== undefined) void action.overlap((ctx) => unmark({ id: found.id }, ctx));
	}, [unmark, selection, marks, action]);
	const [writing, setWriting] = useState<AnchorRecord>();
	const can = held.can.write;
	const startComment = useCallback(() => {
		if (selection === undefined) return;
		const { path, side, line, endLine } = selection.record;
		setWriting({ path, side, line, endLine });
		document.getSelection()?.removeAllRanges();
	}, [selection]);
	const threadActions = useMemo<ThreadActions>(
		() => ({
			...(can?.reply === undefined
				? {}
				: {
						reply: (thread: string, body: string) =>
							void action.overlap((ctx) => can.reply({ thread, body }, ctx)),
					}),
			...(can?.dropDraft === undefined
				? {}
				: { drop: (id: string) => void action.overlap((ctx) => can.dropDraft({ id }, ctx)) }),
			...(can?.removeComment === undefined
				? {}
				: {
						remove: (id: string) => void action.overlap((ctx) => can.removeComment({ id }, ctx)),
						mine: (comment: CommentRecord) => comment.author.key === you,
					}),
			...(can?.resolve === undefined
				? {}
				: {
						resolve: (thread: string, open: boolean) =>
							void action.overlap((ctx) => can.resolve({ thread, ...(open ? { open: true } : {}) }, ctx)),
					}),
		}),
		[can, action, you],
	);
	const underOf = useMemo(() => {
		const replies = new Map<string, CommentRecord[]>();
		for (const each of comments)
			if (each.thread !== "") replies.set(each.thread, [...(replies.get(each.thread) ?? []), each]);
		const items: (UnderItem & { readonly path: string })[] = comments
			.filter((each) => each.thread === "")
			.map((root) => ({
				id: root.id,
				path: root.path,
				side: root.side,
				line: root.endLine,
				node: <Thread actions={threadActions} replies={replies.get(root.id) ?? []} root={root} />,
			}));
		if (writing !== undefined && can?.comment !== undefined) {
			const comment = can.comment;
			const end = writing.endLine ?? writing.line;
			const where = `${writing.path.slice(writing.path.lastIndexOf("/") + 1)}:${writing.line === end ? end : `${writing.line}-${end}`}`;
			items.push({
				id: "writing",
				path: writing.path,
				side: writing.side,
				line: end,
				node: (
					<CommentForm
						label={t("commentOn", where)}
						onCancel={() => setWriting(undefined)}
						onSave={(body) => {
							void action.overlap((ctx) => comment({ anchor: writing, body }, ctx));
							setWriting(undefined);
						}}
						where={t("commentOn", where)}
					/>
				),
			});
		}
		return groupByPath<UnderItem & { readonly path: string }>(items, (each) => each.path);
	}, [comments, threadActions, writing, can, action, t]);
	const drafts = comments.filter((each) => each.state === "draft").length;
	const [askedTour, setAskedTour] = useState(false);
	const jumpTo = useCallback(
		(anchor: AnchorRecord) => setRequest({ path: anchor.path, side: anchor.side, line: anchor.line, seq: nextSeq() }),
		[setRequest],
	);
	const send = canSend ? can?.send : undefined;
	useReviewKeys(root, {
		stop: (step) => {
			const next = (stop ?? -1) + step;
			if (next >= 0 && next < tour.length) goToStop(next);
		},
		mark: markSelection,
		ask: askSelection,
		unmark: removeMarkAt,
		comment: startComment,
	});
	const removeMark = useEffectEvent((id: string) => {
		if (unmark !== undefined) void action.overlap((ctx) => unmark({ id }, ctx));
	});
	// A click on a person's mark (no text being selected) removes it; the server refuses someone else's.
	useEffect(() => {
		const element = root.current;
		if (element === null) return;
		const onClick = (event: MouseEvent) => {
			const id = (event.target as HTMLElement | null)?.closest("mark[data-mark]")?.getAttribute("data-mark");
			if (id != null && document.getSelection()?.isCollapsed !== false) removeMark(id);
		};
		element.addEventListener("click", onClick);
		return () => element.removeEventListener("click", onClick);
	}, []);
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
		<div
			className={styles.screen}
			data-review-screen=""
			data-tour={tour.length > 0 || undefined}
			ref={root}
			tabIndex={-1}
		>
			{selection === undefined ? null : (
				<SelectionBar
					onAsk={askSelection}
					onComment={can?.comment === undefined ? undefined : startComment}
					onMark={mark === undefined ? undefined : markSelection}
					rect={selection.rect}
				/>
			)}
			<header className={styles.head}>
				<Text className={styles.title}>
					{pr.title}
					<span className={styles.prNumber}> #{pr.number}</span>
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
					<span className={styles.tools}>
						{drafts > 0 && send !== undefined ? (
							<Button
								data-send-drafts=""
								hierarchy="primary"
								onClick={() => void action.overlap((ctx) => send(ctx))}
							>
								{t("sendDrafts", drafts)}
							</Button>
						) : null}
						{tour.length === 0 && canSend && can?.askTour !== undefined ? (
							<Button
								data-start-tour=""
								disabled={askedTour}
								hierarchy="secondary"
								onClick={() => {
									const askTour = can.askTour;
									setAskedTour(true);
									void action.overlap((ctx) => askTour(ctx));
								}}
							>
								{askedTour ? t("tourAsked") : t("startTour")}
							</Button>
						) : null}
						{wide ? <LayoutSwitch layout={chosen} onLayout={setChosen} /> : null}
					</span>
				</div>
				{loading ? (
					<Text className={styles.note}>
						<span aria-hidden="true" className={styles.spinner} /> {status.step ?? t("loading")}
					</Text>
				) : null}
				{notes.length > 0 ? <Findings notes={notes} onJump={jumpTo} /> : null}
				{(status.notes ?? []).map((note) => (
					<Text className={styles.note} key={note}>
						{note}
					</Text>
				))}
			</header>
			{tour.length > 0 ? <StopBar more={tourWriting} onStop={goToStop} stop={stop} stops={tour} /> : null}
			{overview.trim() === "" ? null : (
				<details className={styles.overview} data-overview="" open>
					<summary className={styles.overviewTitle}>{t("overview")}</summary>
					<div className={styles.overviewBody}>
						<Markdown text={overview} />
					</div>
				</details>
			)}
			{files.length > 0 ? (
				<div className={styles.files}>
					{shown.map((file) => (
						<FileSection
							available={available(file.path)}
							file={file}
							highlights={highlightsOf.get(file.path)}
							key={file.path}
							layout={layout}
							loadPatch={loadPatch}
							notes={notesOf.get(file.path)}
							target={targetOf(file.path)}
							under={underOf.get(file.path)}
						/>
					))}
					{hidden.length > 0 ? (
						<HiddenFiles
							available={available}
							files={hidden}
							highlightsOf={highlightsOf}
							notesOf={notesOf}
							underOf={underOf}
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
	available,
	files,
	highlightsOf,
	notesOf,
	underOf,
	open,
	onToggle,
	layout,
	loadPatch,
	targetOf,
}: {
	readonly available: (path: string) => boolean;
	readonly files: readonly ReviewFileRecord[];
	readonly highlightsOf: ReadonlyMap<string, readonly ShownHighlight[]>;
	readonly notesOf: ReadonlyMap<string, readonly NoteRecord[]>;
	readonly underOf: ReadonlyMap<string, readonly UnderItem[]>;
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
								available={available(file.path)}
								eager
								file={file}
								highlights={highlightsOf.get(file.path)}
								layout={layout}
								loadPatch={loadPatch}
								notes={notesOf.get(file.path)}
								target={targetOf(file.path)}
								under={underOf.get(file.path)}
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
	// Before the view is measured, the window's width is the best guess: a phone never draws split for a frame.
	const [wide, setWide] = useState(() => typeof window === "undefined" || window.innerWidth >= min);
	useLayoutEffect(() => {
		const element = ref.current;
		if (element === null) return;
		const width = element.getBoundingClientRect().width;
		// No width yet (not laid out): keep the person's layout until there is one.
		if (width > 0) setWide(width >= min);
		const observer = new ResizeObserver(([entry]) => {
			if (entry !== undefined && entry.contentRect.width > 0) setWide(entry.contentRect.width >= min);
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
	more,
}: {
	readonly stops: readonly StopRecord[];
	readonly stop: number | undefined;
	readonly onStop: (stop: number) => void;
	readonly more: boolean;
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
				<span className={styles.stopTitle}>{current?.title ?? t("tourReady")}</span>
				{more ? <span className={styles.quiet}>{t("moreStops")}</span> : null}
			</div>
			{current?.note === undefined ? null : (
				<div className={styles.stopNote}>
					<Markdown text={current.note} />
				</div>
			)}
		</>
	);
}

/**
 * The review's keys while the focus is in it (never in a field): n / p the next or previous file, ] / [ the next or
 * previous hunk, . / , the next or previous walkthrough stop, m mark the selection, a ask about it, x remove a mark
 * of the person's on the selected lines.
 */
function useReviewKeys(
	root: RefObject<HTMLElement | null>,
	handlers: {
		readonly stop: (step: 1 | -1) => void;
		readonly mark: () => void;
		readonly ask: () => void;
		readonly unmark: () => void;
		readonly comment: () => void;
	},
) {
	const stop = useEffectEvent(handlers.stop);
	const mark = useEffectEvent(handlers.mark);
	const ask = useEffectEvent(handlers.ask);
	const unmark = useEffectEvent(handlers.unmark);
	const comment = useEffectEvent(handlers.comment);
	useEffect(() => {
		const element = root.current;
		if (element === null) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.altKey || event.ctrlKey || event.metaKey) return;
			const target = event.target as HTMLElement | null;
			if (target?.closest("input, textarea, [contenteditable='true']")) return;
			const moves: Record<string, () => void> = {
				n: () => jump(element, "[data-review-path]", 1),
				p: () => jump(element, "[data-review-path]", -1),
				"]": () => jump(element, "[data-hunk]", 1),
				"[": () => jump(element, "[data-hunk]", -1),
				".": () => stop(1),
				",": () => stop(-1),
				m: () => mark(),
				a: () => ask(),
				x: () => unmark(),
				c: () => comment(),
			};
			const move = moves[event.key];
			if (move === undefined) return;
			event.preventDefault();
			move();
		};
		element.addEventListener("keydown", onKey);
		return () => element.removeEventListener("keydown", onKey);
	}, [root]);
}

/** Scrolls `root` to the next (or previous) element matching `selector` below the sticky bars. */
function jump(root: HTMLElement, selector: string, step: 1 | -1) {
	const top = root.getBoundingClientRect().top + stickyHeight(root, selector);
	const found = [...root.querySelectorAll<HTMLElement>(selector)];
	const target =
		step === 1
			? found.find((each) => each.getBoundingClientRect().top > top + 2)
			: found.findLast((each) => each.getBoundingClientRect().top < top - 2);
	if (target === undefined) return;
	root.scrollBy({ top: target.getBoundingClientRect().top - top, behavior: "smooth" });
}

/** The height the sticky bars cover over `selector`'s elements: the stop bar, and for a hunk its file's head. */
function stickyHeight(root: HTMLElement, selector: string): number {
	const bar = root.querySelector("[data-stop-bar]")?.getBoundingClientRect().height ?? 0;
	const fileHead =
		selector === "[data-hunk]"
			? (root.querySelector("[data-review-path] > header")?.getBoundingClientRect().height ?? 0)
			: 0;
	return bar + fileHead;
}

/** A person's mark as highlights: its columns on one line, or every selected line whole. */
function markHighlights(mark: MarkRecord): ShownHighlight[] {
	const { path, side, id } = mark;
	if (mark.start !== undefined && mark.end !== undefined && mark.line === mark.endLine)
		return [
			{
				path,
				side,
				line: mark.line,
				start: mark.start,
				end: Math.max(mark.end, mark.start + 1),
				tone: "person",
				id,
			},
		];
	const out: ShownHighlight[] = [];
	for (let line = mark.line; line <= mark.endLine && out.length < 500; line++)
		out.push({ path, side, line, start: 0, end: 1_000_000, tone: "person", id });
	return out;
}

type BarSelection = { readonly record: SelectionRecord; readonly rect: { readonly x: number; readonly y: number } };

/** The person's selection in the diff now and where it is on screen, for the bar over it; none without one. */
function useSelectionBar(root: RefObject<HTMLElement | null>): BarSelection | undefined {
	const [found, setFound] = useState<BarSelection>();
	useEffect(() => {
		let frame = 0;
		const read = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				const element = root.current;
				const selection = document.getSelection();
				if (element === null || selection === null || selection.isCollapsed || selection.rangeCount === 0)
					return setFound(undefined);
				const range = selection.getRangeAt(0);
				const record = selectionOf(element, range, selection.toString());
				if (record === undefined) return setFound(undefined);
				const box = range.getBoundingClientRect();
				setFound({ record, rect: { x: box.left + box.width / 2, y: box.top } });
			});
		};
		document.addEventListener("selectionchange", read);
		root.current?.addEventListener("scroll", read, { passive: true });
		const element = root.current;
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener("selectionchange", read);
			element?.removeEventListener("scroll", read);
		};
	}, [root]);
	return found;
}

/** The small bar over a selection: Ask (into the chat's composer) and Mark. */
function SelectionBar({
	rect,
	onAsk,
	onMark,
	onComment,
}: {
	readonly rect: { readonly x: number; readonly y: number };
	readonly onAsk: () => void;
	readonly onMark: (() => void) | undefined;
	readonly onComment: (() => void) | undefined;
}) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.selectionBar} data-selection-bar="" style={{ left: rect.x, top: rect.y }}>
			<Button hierarchy="tertiary" onClick={onAsk} onMouseDown={(event) => event.preventDefault()}>
				{t("ask")}
			</Button>
			{onMark === undefined ? null : (
				<Button hierarchy="tertiary" onClick={onMark} onMouseDown={(event) => event.preventDefault()}>
					{t("mark")}
				</Button>
			)}
			{onComment === undefined ? null : (
				<Button hierarchy="tertiary" onClick={onComment} onMouseDown={(event) => event.preventDefault()}>
					{t("comment")}
				</Button>
			)}
		</div>
	);
}

const TONE_ORDER = ["risk", "focus", "info"] as const;

/** The agent's findings as a list in the header: their count by tone, each one a jump to its lines. */
function Findings({
	notes,
	onJump,
}: {
	readonly notes: readonly NoteRecord[];
	readonly onJump: (anchor: AnchorRecord) => void;
}) {
	const { t } = useMessages(messages);
	const sorted = [...notes].sort(
		(a, b) => TONE_ORDER.indexOf(a.tone ?? "info") - TONE_ORDER.indexOf(b.tone ?? "info"),
	);
	const risks = notes.filter((note) => note.tone === "risk").length;
	return (
		<details className={styles.findings} data-findings="">
			<summary className={styles.findingsTitle}>
				{t("findings", notes.length)}
				{risks > 0 ? <span className={styles.riskCount}> · {t("risks", risks)}</span> : null}
			</summary>
			<ul className={styles.findingsList}>
				{sorted.map((note) => (
					<li key={note.id}>
						<button
							className={styles.findingRow}
							data-tone={note.tone ?? "info"}
							onClick={() => onJump(note.anchor)}
							type="button"
						>
							<span className={styles.findingWhere}>
								{note.anchor.path.slice(note.anchor.path.lastIndexOf("/") + 1)}:{note.anchor.line}
							</span>
							<span className={styles.findingText}>{firstLine(note.markdown)}</span>
						</button>
					</li>
				))}
			</ul>
		</details>
	);
}

/** A note's first line of words, without Markdown's marks, for the list. */
function firstLine(markdown: string): string {
	const line = markdown.split("\n").find((each) => each.trim() !== "" && !each.startsWith("```")) ?? "";
	return line
		.replace(/[#*_`>]/g, "")
		.trim()
		.slice(0, 140);
}
