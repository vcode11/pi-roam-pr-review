// The `guide` agent tool: a review's effective guide and settings, as `open` answered them. For a reviewer subagent
// given only the review's id, and for the main agent after its context was compacted.

import { agentTool, obj, Workspace } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, getThingWith } from "@earendil-works/pi-roam/v1/worker/harness";
import { SettingsSchema } from "./config.ts";
import { ReviewId, ReviewKind } from "./contract.ts";

const REVIEW_FROM = `\`review\` from ${agentTool(Workspace.name, "things")} or open's answer`;

/** The words every tool that answers settings uses for them. */
export const SETTINGS_TEXT =
	"`settings`: the review guide to follow (the user's or the plugin's, then the repository's .pi/review.md, then this " +
	"review's settings: stops, questions, and whether a reviewer subagent writes the walkthrough), the filter rules " +
	"used, the walkthrough settings, the shown files' changed lines (`coreLines`), where each came from, and problems.";

export function guideTool() {
	return defineTool({
		name: "guide",
		description: `A review's (${REVIEW_FROM}) guide and settings, as open answered them. ${SETTINGS_TEXT}`,
		parameters: obj({ review: ReviewId }),
		structuredOutputSchema: SettingsSchema,
		replay: "safe",
		execute: async ({ review }, _api, context) =>
			answered(
				await chord(async (ctx) => (await getThingWith(ReviewKind, review, "read", ctx)).settings.value, context),
			),
	});
}
