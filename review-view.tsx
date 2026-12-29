// A review on the page (`ReviewScreen`): both the session's side tab and the thing's full view. One scroll holds the
// pull request's head (repository and number, title, its link, base → head with short commits, author, draft, the
// layout), every shown file's diff, and the hidden files with their reason, each opening its diff in place. The layout
// is the person's (a stored page slot); split falls back to unified where the view is too narrow for two columns.

import { Link, SegmentedControl, Text, Tooltip } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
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
import type { ReviewFileRecord, ReviewKind } from "./contract.ts";
import { FileSection, type LoadPatch, PathText, type SectionTarget } from "./file-section.tsx";
import { messages } from "./messages.ts";
import { DiffLayout, type Layout, LineRequest } from "./page.ts";
import styles from "./review.module.css";

/** Below this width (CSS pixels) the view draws unified whatever the person chose. */
const SPLIT_MIN_WIDTH = 760;

export type ReviewRead = ["pr", "files", "ready"];

export function ReviewScreen({ held, thing }: ThingViewProps<typeof ReviewKind, ReviewRead>) {
	const { pr, files, ready } = held.data;
	const { t } = useMessages(messages);
	const [chosen, setChosen] = usePageSlot(DiffLayout);
	const [request] = usePageSlot(LineRequest, thing);
	const root = useRef<HTMLDivElement>(null);
	const wide = useWide(root, SPLIT_MIN_WIDTH);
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
		<div className={styles.screen} ref={root}>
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
			{ready ? (
				<div className={styles.files}>
					{shown.map((file) => (
						<FileSection
							file={file}
							key={file.path}
							layout={layout}
							loadPatch={loadPatch}
							target={targetOf(file.path)}
						/>
					))}
					{hidden.length > 0 ? (
						<HiddenFiles
							files={hidden}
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
	open,
	onToggle,
	layout,
	loadPatch,
	targetOf,
}: {
	readonly files: readonly ReviewFileRecord[];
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
								layout={layout}
								loadPatch={loadPatch}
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
