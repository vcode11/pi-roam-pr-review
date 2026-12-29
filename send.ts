// A person's review comments, delivered to the session's main agent (`sendComments`): one input by that person, placed
// as the server through the sessions plugin's `SessionControl`. The model reads the person's sender block, then a
// `review-comments` element with a comment each: its file, side and lines, their text and what the person says, all
// escaped. Adapted from Pi Roam's plugins/vcs (`send.ts`; MIT, Earendil Inc.; THIRD_PARTY_NOTICES.md).

import {
	type Ctx,
	forbidden,
	type Host,
	invalid,
	type PiRoamPrincipal,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SAID_MAX, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import type { CommentRecord, PullRequestRecord } from "./contract.ts";

/** What a send needs: the server's host (the input is placed as the server), the session, the review, the drafts. */
export type SendComments = {
	readonly host: Pick<Host<PiRoamPrincipal>, "root">;
	readonly session: SessionId;
	readonly review: string;
	readonly pr: PullRequestRecord;
	readonly drafts: readonly CommentRecord[];
	/** The threads the drafts reply in, by id: their first comments, for where a reply is. */
	readonly threads: ReadonlyMap<string, CommentRecord>;
};

/**
 * Delivers `drafts` to session `session`'s main agent as the calling person's one message: refused for anyone but a
 * person, for a person who may not send to the session's agent, and past an input's bound.
 */
export async function sendComments(args: SendComments, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	const principal = ctx.principal;
	if (principal?.kind !== "person") throw forbidden("Only a person sends comments.");
	const text = commentsText(args);
	if (text.length > SAID_MAX)
		throw invalid("args", `The comments read as ${text.length} characters; at most ${SAID_MAX} go in one message.`);
	const access = await ctx.get(SessionAccess, { session: args.session, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		if (answer?.ticks.includes("send") !== true) throw forbidden("You may not send to this session's agent.");
		await args.host.root(
			async (root) =>
				(await root.get(SessionControl, { session: args.session })).send(
					{
						text,
						author: { kind: "person", person: principal.person, name: principal.name },
						requestId: `pr.reviews:${args.review}:${args.drafts.map((each) => each.id).join(",")}`.slice(0, 200),
						whenBusy: "followUp",
					},
					root,
				),
			ctx,
		);
	} finally {
		access.release();
	}
}

/** Asks session `session`'s main agent `text` as the calling person (one input), if they may send there. */
export async function askAgent(
	args: {
		readonly host: Pick<Host<PiRoamPrincipal>, "root">;
		readonly session: SessionId;
		readonly text: string;
		readonly requestId: string;
	},
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const principal = ctx.principal;
	if (principal?.kind !== "person") throw forbidden("Only a person asks for the walkthrough.");
	const access = await ctx.get(SessionAccess, { session: args.session, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		if (answer?.ticks.includes("send") !== true) throw forbidden("You may not send to this session's agent.");
		await args.host.root(
			async (root) =>
				(await root.get(SessionControl, { session: args.session })).send(
					{
						text: args.text,
						author: { kind: "person", person: principal.person, name: principal.name },
						requestId: args.requestId.slice(0, 200),
						whenBusy: "followUp",
					},
					root,
				),
			ctx,
		);
	} finally {
		access.release();
	}
}

/** What the model reads: one element naming the review, a comment each with its place, its lines' text and its words. */
export function commentsText({
	review,
	pr,
	drafts,
	threads,
}: Pick<SendComments, "review" | "pr" | "drafts" | "threads">): string {
	const lines = drafts.map((each) => {
		const root = each.thread === "" ? each : (threads.get(each.thread) ?? each);
		const span = root.endLine > root.line ? `${root.line}-${root.endLine}` : `${root.line}`;
		const attributes = [
			`id="${escaped(each.id)}"`,
			...(each.thread === "" ? [] : [`thread="${escaped(each.thread)}"`]),
			`path="${escaped(root.path)}"`,
			`side="${root.side}"`,
			`lines="${span}"`,
		].join(" ");
		const quote = each.thread === "" && each.quote !== "" ? `\n<quote>\n${escaped(each.quote)}\n</quote>` : "";
		return `<comment ${attributes}>${quote}\n<text>${escaped(each.body)}</text>\n</comment>`;
	});
	const head = `<review-comments review="${escaped(review)}" pr="${escaped(`${pr.repo}#${pr.number}`)}" head="${pr.headSha.slice(0, 10)}">`;
	const how =
		`Review comments on the PR, sent from the review pane. Answer each in its thread with pr__reviews__review__reply({ review: "${escaped(review)}", comment: "<its id>", body }) ` +
		`and resolve a thread you settled with pr__reviews__review__resolve({ review: "${escaped(review)}", comment: "<its id>" }); say in chat what you changed or found.`;
	return `${how}\n${head}\n${lines.join("\n")}\n</review-comments>`;
}

/** `text` safe inside a double-quoted attribute or an element the model reads. */
function escaped(text: string): string {
	return text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
