// The plugin's default review guide, and the settings section every effective guide ends with. A user's guide
// (`pr.reviews.json`'s `guide`) replaces the default; the settings section always follows, so the walkthrough's size,
// questions and subagent limit hold whatever guide is used.

import type { WalkthroughSettings } from "./config.ts";

export const DEFAULT_GUIDE = `# Review guide

The goal is understanding: after the walkthrough the person can explain the change, draw the system around it, and
judge its code. The person reads the diff beside the chat; you steer their view with the review's tools.

## Read first

- Read the core files' patches (\`files\`, \`patch\`). Read code outside the diff at the PR's head commit
  (\`git show <head>:<path>\`), never in a checkout of the default branch: it may not have the change.
- Find what the change relies on: the callers, the state it owns, the guarantees others depend on (ordering,
  idempotency, atomicity, error semantics), and the closest existing code it repeats or should reuse.

## Plan the walkthrough

Write the stops as a story, in this order:

1. The new concept: the type, interface or table the rest is built on.
2. Its core logic.
3. The weakest assumption: the branch or limit that is easiest to get wrong.
4. The callers: who uses it, and what changes for them.
5. Wiring, rollout and failure: configuration, deploy order, what happens when it fails or is rolled back.

Merge or drop steps a small change does not need. Skip mechanical changes (renames, moved code, every caller after
the first that changes the same way, docs, tests) and name what you skip in one line. Show the list of stops when you
start, so the person knows the shape and can jump.

## One stop

- Go to the stop. Highlight two or three exact expressions, not whole lines: \`focus\` for what the stop is about,
  \`risk\` for a limit or a problem, \`info\` for context.
- Explain in chat: the inputs, each highlighted expression and what it decides, then the rule they share. Name each
  highlight by its line so the person can find it.
- Say the risks at the stop they belong to, with evidence (a line, a caller, a test that is missing). Mark a risk you
  did not verify as a hypothesis.
- Add a note only for what must stay on screen after the chat scrolls away: a finding, a diagram, a trace. Draw a
  Mermaid diagram or write a trace only when it explains more than words do.
- Then wait. The person asks, answers, or says "next". The person should ask more than you do. When they ask about
  "this", answer at the line or selection they are at.
`;

const QUESTIONS: Record<WalkthroughSettings["questions"], string> = {
	off: "off. Do not ask the person questions; answer theirs.",
	some:
		"some. At a few stops (the weakest assumption first), end with one question that makes the person run the code in " +
		"their head: concrete inputs, a concrete output, never yes or no. Most questions come from the person.",
	every:
		"every. End each stop with one question that makes the person run the code in their head: concrete inputs, a " +
		"concrete output, never yes or no. When they answer, say what is right first, then what they missed and the line " +
		"that decides it.",
};

/** The settings that hold whatever guide is used, for a PR with `coreLines` changed lines in its shown files. */
export function settingsSection(walkthrough: WalkthroughSettings, coreLines: number): string {
	const { min, max } = walkthrough.stops;
	const stops = min === max ? `${min}` : `${min} to ${max}`;
	const size =
		coreLines > walkthrough.subagentLines
			? `${coreLines} changed lines in the shown files, more than the limit of ${walkthrough.subagentLines}. Spawn a ` +
				"reviewer subagent: give it the review id and this guide (the review's guide tool answers it), have it read the " +
				"diff and the code at the head and write the stops with tour. Then walk the person through them yourself."
			: `${coreLines} changed lines in the shown files, within the limit of ${walkthrough.subagentLines}. Read the ` +
				"diff and write the stops yourself.";
	return [
		"## Settings for this review",
		"",
		`- Stops: ${stops}.`,
		`- Questions: ${QUESTIONS[walkthrough.questions]}`,
		`- Size: ${size}`,
		"",
	].join("\n");
}
