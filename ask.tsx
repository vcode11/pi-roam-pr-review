// Ask from a review: the review's selection mentioned in the chat. A selection is its own mention type
// (`SelectionMention`): on the page it opens the review; the composer part below takes the review pane's Ask (a page
// slot, `AskRequest`) and inserts the mention at the caret of the composer of the review's session, once.

import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { CodeIcon, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { mentionType } from "@earendil-works/pi-roam/v1/web/mentions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { SelectionMention } from "./contract.ts";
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
