// The review's comment threads for the agents: read them (`comments`), answer one (`reply`: sent at once), and resolve
// one (`resolve`). The person writes drafts in the pane and sends them as one message. Shaped as Pi Roam's
// `pi__vcs__tools` (`plugins/vcs/tools.ts`).

import { agentTool, arr, bool, int, obj, oneOf, opt, str, Workspace } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, getThingWith } from "@earendil-works/pi-roam/v1/worker/harness";
import { type CommentRecord, ReviewId, ReviewKind } from "./contract.ts";

const REVIEW_FROM = `\`review\` from ${agentTool(Workspace.name, "things")} or open's answer`;

const ToolComment = obj({
	id: str(),
	thread: opt(str()),
	path: str(),
	side: str(),
	line: int(),
	endLine: int(),
	quote: opt(str()),
	body: str(),
	author: str(),
	state: str(),
});

export function commentTools() {
	return [commentsTool(), replyTool(), resolveTool()];
}

function commentsTool() {
	return defineTool({
		name: "comments",
		description:
			`A review's (${REVIEW_FROM}) comment threads, oldest first: each comment's id, thread (none: it starts one), ` +
			"place (path, side, lines), quote of its lines (a thread's first), body, author and state (sent, resolved). " +
			"`state`: open (default: sent threads not resolved), resolved, or all. Drafts are the person's alone until sent.",
		parameters: obj({ review: ReviewId, state: opt(oneOf("open", "resolved", "all")) }),
		structuredOutputSchema: obj({ comments: arr(ToolComment) }),
		replay: "safe",
		execute: async ({ review, state }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const all = (await getThingWith(ReviewKind, review, "read", ctx)).comments.value.filter(
						(each) => each.state !== "draft",
					);
					const roots = new Map(all.filter((each) => each.thread === "").map((each) => [each.id, each]));
					const wanted = state ?? "open";
					const keep = (each: CommentRecord) => {
						const root = each.thread === "" ? each : roots.get(each.thread);
						if (root === undefined) return false;
						return wanted === "all" || (wanted === "resolved") === (root.state === "resolved");
					};
					return { comments: all.filter(keep).map(toolComment) };
				}, context),
			),
	});
}

function replyTool() {
	return defineTool({
		name: "reply",
		description: `Answers thread \`thread\` in a review (${REVIEW_FROM}); the person sees it at once under the thread's lines. Answers the reply's id.`,
		parameters: obj({ review: ReviewId, thread: str({ min: 1, max: 40 }), body: str({ min: 1, max: 8000 }) }),
		structuredOutputSchema: obj({ id: str() }),
		execute: async ({ review, thread, body }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const ref = await getThingWith(ReviewKind, review, "write", ctx);
					return { id: await ref.reply({ thread, body }, ctx) };
				}, context),
			),
	});
}

function resolveTool() {
	return defineTool({
		name: "resolve",
		description: `Marks thread \`thread\` of a review (${REVIEW_FROM}) resolved, or open again (\`open: true\`).`,
		parameters: obj({ review: ReviewId, thread: str({ min: 1, max: 40 }), open: opt(bool()) }),
		structuredOutputSchema: obj({ thread: str() }),
		execute: async ({ review, thread, open }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const ref = await getThingWith(ReviewKind, review, "write", ctx);
					await ref.resolve({ thread, ...(open === undefined ? {} : { open }) }, ctx);
					return { thread };
				}, context),
			),
	});
}

function toolComment(each: CommentRecord) {
	return {
		id: each.id,
		...(each.thread === "" ? {} : { thread: each.thread }),
		path: each.path,
		side: each.side,
		line: each.line,
		endLine: each.endLine,
		...(each.thread === "" ? { quote: each.quote } : {}),
		body: each.body,
		author: each.author.name || each.author.kind,
		state: each.state,
	};
}
