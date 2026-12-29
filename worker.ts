// The review kind's agent tools on a session's worker: open a pull request as a review (read on the machine where
// the conversation works, filtered, its patches stored), and read its files and patches.

import {
	agentTool,
	arr,
	bool,
	type Context,
	contribute,
	defineFacet,
	idOf,
	int,
	invalid,
	obj,
	opt,
	str,
	ThingsList,
	Workspace,
	WorkspaceId,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	MAKER_NOTE,
	makeAsAgents,
	SessionHarness,
	type SessionObjects,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	HiddenReasonSchema,
	PATCH_MAX,
	type PatchRecord,
	PatchSchema,
	RepoPath,
	type ReviewFileRecord,
	ReviewId,
	ReviewKind,
} from "./contract.ts";
import type { FileDiff } from "./diff.ts";
import { Attributes, DEFAULT_RULES, hiddenReason } from "./filter.ts";
import { type Run, readPullRequest } from "./github.ts";
import { reviewsPlugin } from "./plugin.ts";

const OPEN = agentTool(Workspace.name, "open");
const REVIEW_FROM = `\`review\` from ${agentTool(Workspace.name, "things")} or open's answer`;

const INSTRUCTIONS = [
	"A review is one GitHub pull request at pinned commits, shown beside the person as a clean diff:",
	"tests, lockfiles, generated files and assets are hidden by default and listed with their reason.",
	`Open one with open({ pr }) (a URL, owner/repo#n, or a number in your folder's repository), then show it with ${OPEN}({ thing: review }).`,
	"Read the files with files and one patch with patch; read code outside the diff at the head commit with git.",
].join("\n");

/** Patches go to the server in batches of at most this many characters. */
const BATCH_MAX = 512 * 1024;

const STDERR_MAX = 4096;

export default defineFacet((host) => {
	contribute(host, reviewsPlugin.id("agent"), (self) => {
		const harness = self.registry(SessionHarness);
		thingTools(self, ReviewKind, {
			description: "PR reviews: a GitHub pull request as a clean diff beside the person, read with them.",
			instructions: INSTRUCTIONS,
			tools: ({ here }) => [openTool(here, harness), filesTool(), patchTool()],
		});
	});
});

type HarnessRegistry = { readonly value: import("@earendil-works/pi-roam/v1/worker/harness").OpenHarness | undefined };

function openTool(here: SessionObjects["here"], harness: HarnessRegistry) {
	return defineTool({
		name: "open",
		description:
			"Opens a GitHub pull request as a review: reads it with gh and git on the machine where you work (a checkout " +
			"of its repository there reads any size; elsewhere GitHub's diff is used), pins its base and head, hides " +
			`noise, and stores every patch. In your session or a place (${WORKSPACE_FROM}). Answers the review, the ` +
			`pinned commits and the files with why each hidden one is hidden. Next, call ${OPEN}({ thing: review }). ${MAKER_NOTE}`,
		parameters: obj({
			pr: str({ min: 1, max: 500 }),
			workspace: opt(WorkspaceId),
		}),
		structuredOutputSchema: obj({
			review: ReviewId,
			title: str(),
			url: str(),
			base: str(),
			head: str(),
			mergeBase: str(),
			source: str(),
			files: arr(FileSummary),
		}),
		execute: async ({ pr: ref, workspace }, api, context) => {
			const open = harness.value;
			if (open === undefined) throw invalid("args", "The session's harness is not open yet.");
			const location = await open.location(conversationKey(api.conversationId), context);
			if (location === undefined) throw invalid("args", "This conversation works in no folder: give it one first.");
			const env = await open.env(location, context);
			if (env === undefined) throw invalid("args", "The machine where this conversation works can't be reached.");
			const run: Run = (argv, options) => capture(env, location.folder, argv, options, context);

			const read = await readPullRequest(run, ref);
			const attributes = new Attributes(read.attributes);
			const files: ReviewFileRecord[] = read.files.map((file) => fileRecord(file, attributes));
			const result = await chord(async (ctx) => {
				const at = workspace ?? here.info.value.workspace;
				const list = await ctx.get(ThingsList, { workspace: at, kind: ReviewKind.name, from: "here" });
				const watched = await list.list.watch(ctx);
				const rows = watched.value.rows;
				await watched.stop();
				for (const row of rows) {
					if (!row.available || !row.ticks.includes("read")) continue;
					const review = idOf(ReviewKind, row);
					if (review === undefined) continue;
					const ref = await getThingWith(ReviewKind, review, "read", ctx);
					const pr = ref.pr.value;
					if (
						ref.ready.value &&
						pr.repo.toLowerCase() === read.pr.repo.toLowerCase() &&
						pr.number === read.pr.number &&
						pr.headSha === read.pr.headSha
					)
						return { review, pr, files: ref.files.value, source: ref.source.value };
				}
				const review = await makeAsAgents(
					here,
					workspace,
					ReviewKind,
					{
						name: `#${read.pr.number} ${read.pr.title}`.slice(0, 200),
						input: { pr: { ...read.pr, body: read.pr.body.slice(0, 65_536) }, files, source: read.source },
					},
					ctx,
				);
				const writer = await getThingWith(ReviewKind, review, "write", ctx);
				for (const batch of batches(read.files)) await writer.addPatches({ patches: batch }, ctx);
				await writer.markReady(ctx);
				return { review, pr: read.pr, files, source: read.source };
			}, context);
			return answered({
				review: result.review,
				title: result.pr.title,
				url: result.pr.url,
				base: `${result.pr.baseRef} ${result.pr.baseSha}`,
				head: `${result.pr.headRef} ${result.pr.headSha}`,
				mergeBase: result.pr.mergeBase,
				source: result.source,
				files: result.files.map(summary),
			});
		},
	});
}

const FileSummary = obj({
	path: str(),
	previous: opt(str()),
	status: str(),
	additions: int(),
	deletions: int(),
	binary: bool(),
	hidden: opt(HiddenReasonSchema),
});

function summary(file: ReviewFileRecord) {
	return {
		path: file.path,
		...(file.previous !== undefined ? { previous: file.previous } : {}),
		status: file.status,
		additions: file.additions,
		deletions: file.deletions,
		binary: file.binary,
		...(file.hidden !== undefined ? { hidden: file.hidden } : {}),
	};
}

function filesTool() {
	return defineTool({
		name: "files",
		description: `A review's (${REVIEW_FROM}) pull request, pinned commits and files, each hidden one with its reason.`,
		parameters: obj({ review: ReviewId }),
		structuredOutputSchema: obj({ title: str(), url: str(), base: str(), head: str(), files: arr(FileSummary) }),
		replay: "safe",
		execute: async ({ review }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const ref = await getThingWith(ReviewKind, review, "read", ctx);
					const pr = ref.pr.value;
					return {
						title: pr.title,
						url: pr.url,
						base: `${pr.baseRef} ${pr.mergeBase}`,
						head: `${pr.headRef} ${pr.headSha}`,
						files: ref.files.value.map(summary),
					};
				}, context),
			),
	});
}

function patchTool() {
	return defineTool({
		name: "patch",
		description: `One file's unified diff in a review (${REVIEW_FROM}), from the merge base to the head.`,
		parameters: obj({ review: ReviewId, path: RepoPath }),
		structuredOutputSchema: PatchSchema,
		replay: "safe",
		execute: async ({ review, path }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const ref = await getThingWith(ReviewKind, review, "read", ctx);
					return ref.patch({ path }, ctx);
				}, context),
			),
	});
}

function fileRecord(file: FileDiff, attributes: Attributes): ReviewFileRecord {
	const hidden = hiddenReason(file, DEFAULT_RULES, attributes);
	return {
		path: file.path,
		...(file.previous !== undefined ? { previous: file.previous } : {}),
		status: file.status,
		additions: file.additions,
		deletions: file.deletions,
		binary: file.binary,
		...(hidden !== undefined ? { hidden } : {}),
	};
}

/** A file's patch as stored: cut at a line past `PATCH_MAX`. */
export function storedPatch(text: string): PatchRecord {
	if (text.length <= PATCH_MAX) return { text, cut: false };
	const end = text.lastIndexOf("\n", PATCH_MAX);
	return { text: text.slice(0, end > 0 ? end + 1 : PATCH_MAX), cut: true };
}

function* batches(files: readonly FileDiff[]): Generator<{ path: string; patch: PatchRecord }[]> {
	let batch: { path: string; patch: PatchRecord }[] = [];
	let size = 0;
	for (const file of files) {
		const stored = storedPatch(file.patch);
		const patch = { ...stored, cut: stored.cut || file.patchCut === true };
		if (batch.length > 0 && size + patch.text.length > BATCH_MAX) {
			yield batch;
			batch = [];
			size = 0;
		}
		batch.push({ path: file.path, patch });
		size += patch.text.length;
	}
	if (batch.length > 0) yield batch;
}

async function capture(
	env: import("@earendil-works/pi-roam/v1/worker").ExecutionEnv,
	cwd: string,
	argv: readonly string[],
	options: { readonly limit: number; readonly timeoutMs: number },
	context: Context,
) {
	const run = withCancel(context);
	let stdout = "";
	let stderr = "";
	let cut = false;
	const result = await env.exec(
		argv,
		{
			cwd,
			timeout: options.timeoutMs,
			env: { GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" },
			onOutput: (text, _context, info) => {
				if (info.stream === "stderr") {
					if (stderr.length < STDERR_MAX) stderr += text;
					return;
				}
				if (cut) return;
				stdout += text;
				if (stdout.length > options.limit) {
					stdout = stdout.slice(0, options.limit);
					cut = true;
					run.cancel(new Error("output bound reached"));
				}
			},
		},
		run.context,
	);
	if (result.ok) return { exitCode: result.value.exitCode, stdout, stderr: stderr.slice(0, STDERR_MAX), cut };
	if (cut) return { exitCode: 0, stdout, stderr: "", cut };
	context.abortSignal?.throwIfAborted();
	return { exitCode: -1, stdout, stderr: `${argv[0]}: ${result.error.message}`, cut };
}
