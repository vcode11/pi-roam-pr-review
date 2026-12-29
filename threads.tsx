// Comment threads under their lines (`Thread`) and the form a comment or a reply is written in (`CommentForm`). A
// person's comments are drafts until Send; the agent's replies come sent. Adapted from Pi Roam's plugins/vcs
// (`comments.tsx`; MIT, Earendil Inc.; THIRD_PARTY_NOTICES.md).

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Text, TextArea } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { CommentRecord } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./review.module.css";

/** What a thread can do: reply (a draft), drop a draft, resolve or open again; each undefined where not allowed. */
export type ThreadActions = {
	readonly reply?: (thread: string, body: string) => void;
	readonly drop?: (id: string) => void;
	/** Removes a sent comment; offered on the viewer's own (`mine`). */
	readonly remove?: (id: string) => void;
	readonly mine?: (comment: CommentRecord) => boolean;
	readonly resolve?: (thread: string, open: boolean) => void;
};

export function Thread({
	root,
	replies,
	actions,
}: {
	readonly root: CommentRecord;
	readonly replies: readonly CommentRecord[];
	readonly actions: ThreadActions;
}) {
	const { t } = useMessages(messages);
	const [replying, setReplying] = useState(false);
	const resolved = root.state === "resolved";
	return (
		<div className={styles.thread} data-thread={root.id} data-state={root.state}>
			{[root, ...replies].map((each) => (
				<div
					className={styles.comment}
					data-comment={each.id}
					data-draft={each.state === "draft" || undefined}
					key={each.id}
				>
					<div className={styles.commentHead}>
						<span className={styles.author}>
							{each.author.name || t(each.author.kind === "agent" ? "agent" : "someone")}
						</span>
						{each.state === "draft" ? <span className={styles.badge}>{t("draft")}</span> : null}
						{each === root && resolved ? <span className={styles.badge}>{t("resolved")}</span> : null}
						{each.state === "draft" && actions.drop !== undefined ? (
							<Button className={styles.commentAct} hierarchy="tertiary" onClick={() => actions.drop?.(each.id)}>
								{t("deleteDraft")}
							</Button>
						) : each.state !== "draft" && actions.remove !== undefined && actions.mine?.(each) === true ? (
							<Button
								className={styles.commentAct}
								hierarchy="tertiary"
								onClick={() => actions.remove?.(each.id)}
							>
								{t("deleteDraft")}
							</Button>
						) : null}
					</div>
					<div className={styles.commentBody}>
						<Markdown text={each.body} />
					</div>
				</div>
			))}
			{replying ? (
				<CommentForm
					label={t("reply")}
					onCancel={() => setReplying(false)}
					onSave={(body) => {
						actions.reply?.(root.id, body);
						setReplying(false);
					}}
				/>
			) : (
				<div className={styles.threadActs}>
					{actions.reply === undefined || root.state === "draft" ? null : (
						<Button hierarchy="tertiary" onClick={() => setReplying(true)}>
							{t("reply")}
						</Button>
					)}
					{actions.resolve === undefined || root.state === "draft" ? null : (
						<Button hierarchy="tertiary" onClick={() => actions.resolve?.(root.id, resolved)}>
							{resolved ? t("reopen") : t("resolve")}
						</Button>
					)}
				</div>
			)}
		</div>
	);
}

/** A comment being written: its text, Save draft and Cancel. */
export function CommentForm({
	label,
	where,
	onSave,
	onCancel,
}: {
	readonly label: string;
	readonly where?: string;
	readonly onSave: (body: string) => void;
	readonly onCancel: () => void;
}) {
	const { t } = useMessages(messages);
	const [body, setBody] = useState("");
	const save = () => {
		if (body.trim() !== "") onSave(body.trim());
	};
	return (
		<div className={styles.commentForm} data-comment-form="">
			{where === undefined ? null : <Text className={styles.quiet}>{where}</Text>}
			<TextArea
				aria-label={label}
				autoFocus
				onKeyDown={(event: { key: string; metaKey: boolean; ctrlKey: boolean; preventDefault: () => void }) => {
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
						event.preventDefault();
						save();
					}
					if (event.key === "Escape") onCancel();
				}}
				onValueChange={(value: string) => setBody(value)}
				placeholder={t("commentPlaceholder")}
				value={body}
			/>
			<div className={styles.threadActs}>
				<Button disabled={body.trim() === ""} hierarchy="primary" onClick={save}>
					{t("saveDraft")}
				</Button>
				<Button hierarchy="tertiary" onClick={onCancel}>
					{t("cancel")}
				</Button>
			</div>
		</div>
	);
}
