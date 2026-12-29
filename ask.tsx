// Ask from a review: the review's selection mentioned in the chat. A selection is its own mention type
// (`SelectionMention`): on the page it opens the review; the composer part below takes the review pane's Ask (a page
// slot, `AskRequest`) and inserts the mention at the caret of the composer of the review's session, once.

import type { FacetSelf, ThingId } from "@earendil-works/pi-roam/v1";
import { ShownThings } from "@earendil-works/pi-roam/v1/harness";
import { mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { CodeIcon, useEvents, useHeld, usePageSlot, useThings } from "@earendil-works/pi-roam/v1/web";
import { mentionType } from "@earendil-works/pi-roam/v1/web/mentions";
import { type ComposerButtonProps, composerPart, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { ReviewKind, SelectionMention } from "./contract.ts";
import { messages } from "./messages.ts";
import { AskRequest } from "./page.ts";
import { reviewsPlugin } from "./plugin.ts";

/** Registers the selection mention (no source: only Ask inserts one) and the composer part that takes an Ask. */
export function askParts(self: FacetSelf): void {
	mentionType(self, SelectionMention, {
		title: messages.message("selectionTitle"),
		icon: CodeIcon,
		open: (subject) => ({
			kind: "target",
			target: { kind: "thing", workspace: subject.workspace as never, thing: subject.review as never },
		}),
	});
	composerPart(self, { slot: "below", part: reviewsPlugin.id("ask"), component: TakeAsk });
	composerPart(self, { slot: "below", part: reviewsPlugin.id("front"), component: BringToFront });
}

const NO_READ = [] as const;

/**
 * Brings a review the agents show (their `open`, as the coding app's `useShownThings` follows it) to the front of the
 * session's side, where the shown thing opens without the focus. Only reviews of this session: a review just made may
 * reach the session's list after its event, so a shown id waits there. Draws nothing.
 */
function BringToFront({ where }: ComposerButtonProps) {
	const session = where.session;
	const side = useSessionSide();
	const hold = useHeld(ShownThings, session === undefined ? undefined : { session }, NO_READ);
	const reviews = useThings(where.workspace, { kind: ReviewKind });
	const [waiting, setWaiting] = useState<readonly string[]>([]);
	useEvents(hold.kind === "ready" ? hold.held.can.read?.shown : undefined, ({ value }) =>
		setWaiting((before) => [...before, value.thing]),
	);
	useEffect(() => {
		if (waiting.length === 0 || side === undefined || reviews.kind !== "ready") return;
		const ids = new Set(reviews.rows.map((row) => row.thing as string));
		const found = waiting.filter((thing) => ids.has(thing));
		if (found.length === 0) return;
		for (const thing of found) side.open(thing as ThingId, { focus: true });
		setWaiting((before) => before.filter((thing) => !found.includes(thing)));
	}, [waiting, reviews, side]);
	return null;
}

/** Inserts the pane's newest Ask into this composer when it is the review's session's; draws nothing. */
function TakeAsk({ where, insert, focus }: ComposerButtonProps) {
	const [ask, setAsk] = usePageSlot(AskRequest);
	useEffect(() => {
		if (ask === null || ask.taken || where.session === undefined || where.session !== ask.workspace) return;
		setAsk({ ...ask, taken: true });
		insert([{ ...mentionPart(SelectionMention, ask.subject, ask.label), id: `ask-${ask.seq}` }, " "]);
		focus();
	}, [ask, where.session, setAsk, insert, focus]);
	return null;
}
