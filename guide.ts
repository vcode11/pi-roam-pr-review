// The plugin's default review guide, and the section every effective guide ends with: the walkthrough's rules (one stop
// per turn, the person's position is browsing) and this review's settings. A user's guide (`pr.reviews.json`'s
// `guide`) replaces the default; the rules and settings always follow, so they hold whatever guide is used.

import type { WalkthroughSettings } from "./config.ts";

export const DEFAULT_GUIDE = `# Review guide

The goal is understanding: after the review the person can explain the change, draw the system around it, and judge
its code.

## Read

- Read the shown files' patches (\`files\`, \`patch\`). Read code outside the diff at the PR's head
  (\`git show <head>:<path>\`), never in a checkout of the default branch.
- Find what the change relies on: callers, the state it owns, the guarantees others depend on (ordering, idempotency,
  atomicity, error semantics), and the existing code it repeats or should reuse.
- Check the base: a PR that branched before a related change merged can behave differently after the merge.

## Plan the stops

Order the stops as a story:

1. The new concept: the type, interface or table the rest is built on.
2. Its core logic.
3. The weakest assumption: the branch or limit that is easiest to get wrong.
4. The callers.
5. Wiring, rollout and failure.

Drop steps a small change does not need. Skip mechanical changes (renames, moved code, every caller after the first
that changes the same way, docs, tests) and name what you skip in one line.

## A stop

- Highlight two or three exact expressions, not whole lines: \`focus\` for what the stop is about, \`risk\` for a limit
  or a problem, \`info\` for context.
- Explain in a few short paragraphs: the inputs, each highlighted expression and what it decides, then the rule they
  share. Name each highlight by its line and tone.
- Say a risk at the stop it belongs to, with evidence. Mark a risk you did not verify as a hypothesis.
- Add a note only for what must stay on screen: a finding, a diagram, a trace.
`;

const QUESTIONS: Record<WalkthroughSettings["questions"], string> = {
	off: "off. Do not ask questions; answer the person's.",
	some:
		"some. At the weakest assumption and at one or two other stops, end with one check question. The person asks " +
		"most questions.",
	every: "every. End each stop with one check question.",
};

/** The walkthrough's rules, which hold with any guide. */
const RULES = `## How to walk (these rules hold with any guide)

1. Call open first, before any other reading: it shows the review to the person at once. After open: write a short overview with overview({ review, markdown }) (what changes
   and why, in a few sentences, maybe one Mermaid diagram) and put each finding at its line with note({ review, anchor,
   markdown, tone: "risk" | "info" | "focus" }). Then ask: "Do you want the tour?" Wait for the answer.
2. When the person wants the tour: write all stops with tour (the stop bar shows their titles). In chat, list the
   titles in one line each and name what you skip. Then do stop 1.
3. One stop per turn: go({ stop }) (it moves the person's view and replaces the highlights), explain only that stop,
   ask the check question if the settings say so, then stop and wait. Never explain more than one stop in a message.
4. Advance only when the person says so in chat ("next", "go on"). Their position, the stop open in their stop bar and
   their stop keys are browsing: they may skim ahead or back. That is never progress, an answer, or consent to go on.
5. "This" or "here" in their message is the selection or lines in your prompt's pr-review section: answer there. "Move
   me there" or "show me": go({ anchor, highlights }) with a focus highlight.
6. A check question makes the person run the code in their head: concrete inputs, ask for a concrete output (a count,
   which items, which status), answerable from the highlighted code, never yes or no. When they answer, say what is
   right first, then the nuance they missed and the line that decides it. Then wait for "next".
`;

/** The rules and settings that end every guide, for a PR with `coreLines` changed lines in its shown files. */
export function settingsSection(walkthrough: WalkthroughSettings, coreLines: number): string {
	const { min, max } = walkthrough.stops;
	const stops = min === max ? `${min}` : `${min} to ${max}`;
	const size =
		coreLines > walkthrough.subagentLines
			? `${coreLines} changed lines in the shown files, more than the limit of ${walkthrough.subagentLines}. Spawn a ` +
				"reviewer subagent: give it the review id; it calls guide({ review }), reads the diff and the code at the head, " +
				"and writes the stops with tour. Then walk the person through them yourself, one stop per turn."
			: `${coreLines} changed lines in the shown files, within the limit of ${walkthrough.subagentLines}. Write the ` +
				"stops yourself.";
	return [
		RULES,
		"## Settings for this review",
		"",
		`- Stops: ${stops}.`,
		`- Questions: ${QUESTIONS[walkthrough.questions]}`,
		`- Size: ${size}`,
		"",
	].join("\n");
}
