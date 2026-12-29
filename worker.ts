// The review kind's agent tools on a session's worker: open a pull request as a review (read on the machine where
// the conversation works, filtered, its patches stored), and read its files and patches.

import {
	agentTool,
	arr,
	awaitWithContext,
	bool,
	type Context,
	type Ctx,
	contribute,
	defineFacet,
	idOf,
	int,
	invalid,
	obj,
	opt,
	type PiRoamPrincipal,
	type Static,
	str,
	ThingsList,
	Workspace,
	WorkspaceId,
	withAbortSignal,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { conversationKey, type Location } from "@earendil-works/pi-roam/v1/harness";
import { chord, type ExecutionEnv, placedFolder } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	MAKER_NOTE,
	makeAsAgents,
	type OpenHarness,
	SessionHarness,
	type SessionObjects,
	thingHarness,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	HiddenReasonSchema,
	PATCH_MAX,
	PATCHES_MAX,
	type PatchRecord,
	PatchSchema,
	type PullRequestRecord,
	RepoPath,
	type ReviewFileRecord,
	ReviewId,
	ReviewKind,
} from "./contract.ts";
import type { FileDiff } from "./diff.ts";
import { Attributes, DEFAULT_RULES, hiddenReason } from "./filter.ts";
import { parsePullRequestRef, type Run, readPullRequest } from "./github.ts";
import { randomKey, sha256 } from "./key.ts";
import { reviewsPlugin } from "./plugin.ts";
import { walkthroughTools, whereSection } from "./walkthrough.ts";

const OPEN = agentTool(Workspace.name, "open");
const REVIEW_FROM = `\`review\` from ${agentTool(Workspace.name, "things")} or open's answer`;

const INSTRUCTIONS = [
	"A review is one GitHub pull request at pinned commits, shown beside the person as a clean diff:",
	"tests, lockfiles, generated files and assets are hidden by default and listed with their reason.",
	`Open one with open({ pr }) (a URL, owner/repo#n, or a number in your folder's repository; \`folder\`: read from a checkout elsewhere on your machine), then show it with ${OPEN}({ thing: review }).`,
	"Read the files with files and one patch with patch; read code outside the diff at the head commit with git.",
	"Walk the person through it: write the stops with tour, then go to each stop and explain it in chat; highlight marks code without moving their view; note keeps a finding or a Mermaid diagram under lines.",
	"Your prompt shows where each person is in each review (file, visible lines, selection, stop) before every request.",
].join("\n");

/** Patches go to the server in batches of at most this many characters. */
const BATCH_MAX = 512 * 1024;

const STDERR_MAX = 4096;

/**
 * The environment of every command: nothing prompts or opens a dialog (as `git-run.ts`). The system git configuration
 * stays: a credential helper for fetches often lives there.
 */
const RUN_ENV: Record<string, string> = {
	GIT_OPTIONAL_LOCKS: "0",
	GIT_NO_LAZY_FETCH: "1",
	GIT_TERMINAL_PROMPT: "0",
	GIT_PAGER: "cat",
	GIT_ASKPASS: "",
	SSH_ASKPASS: "",
	LC_ALL: "C",
	GH_PROMPT_DISABLED: "1",
	GH_NO_UPDATE_NOTIFIER: "1",
	NO_COLOR: "1",
};

export default defineFacet((host) => {
	contribute(host, reviewsPlugin.id("agent"), (self) => {
		const harness = self.registry(SessionHarness);
		thingTools(self, ReviewKind, {
			description: "PR reviews: a GitHub pull request as a clean diff beside the person, read with them.",
			instructions: INSTRUCTIONS,
			tools: ({ here }) => [openTool(here, harness), filesTool(), patchTool(), ...walkthroughTools()],
		});
		thingHarness(self, ReviewKind, (things) => ({ prompt: [whereSection(things)] }));
	});
});

type HarnessRegistry = { readonly value: OpenHarness | undefined };

/**
 * Opens under way on this worker, by place and PR: a second open of the same PR waits for the first. The work runs in
 * a context of its own, cancelled only when every caller waiting on it has gone.
 */
const opening = new Map<
	string,
	{ readonly answer: Promise<OpenAnswer>; waiters: number; readonly cancel: () => void }
>();

type OpenAnswer = { readonly review: ReviewId; readonly notes: string[] } & ReviewSummary;

function openTool(here: SessionObjects["here"], harness: HarnessRegistry) {
	return defineTool({
		name: "open",
		description:
			"Opens a GitHub pull request as a review: reads it with gh and git on the machine where you work, pins its " +
			"base and head, hides noise, and stores every patch. A checkout of its repository (any remote, a fork's " +
			"upstream too) in your folder, or in `folder` (a full path on the same machine), reads any size; elsewhere " +
			"GitHub's files API is used (at most 3,000 files). A ready review of the same PR head in that place is " +
			`answered again. In your session or a place (${WORKSPACE_FROM}). Answers the review, the pinned commits and the ` +
			`files with why each hidden one is hidden. Next, call ${OPEN}({ thing: review }). ${MAKER_NOTE}`,
		parameters: obj({
			pr: str({ min: 1, max: 500 }),
			workspace: opt(WorkspaceId),
			folder: opt(str({ min: 1, max: 4096 })),
		}),
		structuredOutputSchema: obj({ review: ReviewId, notes: arr(str()), ...ReviewSummaryFields }),
		execute: async ({ pr: ref, workspace, folder }, api, context) => {
			const open = harness.value;
			if (open === undefined) throw invalid("args", "The session's harness is not open yet.");
			const location = await open.location(conversationKey(api.conversationId), context);
			if (location === undefined) throw invalid("args", "This conversation works in no folder: give it one first.");
			const at = folder === undefined ? location : await placed(open, location.machine, folder, context);
			const env = await open.env(at, context);
			if (env === undefined) throw invalid("args", `You can't work on the machine of ${at.folder} now.`);
			const parsed = parsePullRequestRef(ref);
			const key = `${workspace ?? here.info.value.workspace}|${(parsed.repo ?? at.folder).toLowerCase()}#${parsed.number}`;
			let pending = opening.get(key);
			if (pending === undefined) {
				const own = new AbortController();
				const shared = detached(context, own.signal);
				const run: Run = (argv, options) => capture(env, at.folder, argv, options, shared);
				const answer = openReview(here, workspace, run, ref, shared).finally(() => opening.delete(key));
				pending = { answer, waiters: 0, cancel: () => own.abort(new Error("every caller went away")) };
				opening.set(key, pending);
			}
			const waiting = pending;
			waiting.waiters++;
			try {
				return answered(await awaitWithContext(waiting.answer, context));
			} finally {
				waiting.waiters--;
				if (waiting.waiters === 0 && context.abortSignal?.aborted) waiting.cancel();
			}
		},
	});
}

/**
 * `context`'s values (the worker's host for `chord()` among them) with `signal` as its only cancellation, not
 * `context`'s: for work that outlives the call that started it.
 */
function detached(context: Context, signal: AbortSignal): Context {
	const values: Context = {
		abortSignal: undefined,
		telemetry: context.telemetry,
		value: (key) => context.value(key),
		toString: () => `${context}.Detached`,
	};
	return withAbortSignal(signal, values);
}

/** Location `folder` on `machine` as the agents' environment there places it; refused where they may not work. */
async function placed(open: OpenHarness, machine: Location["machine"], folder: string, context: Context) {
	const env = await open.env({ machine, folder }, context);
	if (env === undefined) throw invalid("args", `You can't work on the machine of ${folder} now.`);
	const full = await placedFolder(env, folder, context);
	if (!full.ok) throw invalid("args", `${folder} can't be used: ${full.error.message}`);
	return { machine, folder: full.value };
}

async function openReview(
	here: SessionObjects["here"],
	workspace: WorkspaceId | undefined,
	run: Run,
	ref: string,
	context: Context,
): Promise<OpenAnswer> {
	const read = await readPullRequest(run, ref);
	const attributes = new Attributes(read.attributes);
	const files: ReviewFileRecord[] = read.files.map((file) => fileRecord(file, attributes));
	const notes = [...read.notes];
	if (attributes.exhausted)
		notes.push(
			"Some paths cost too much to match against .gitattributes; those paths were not checked for linguist-generated.",
		);
	const patches = [...batches(read.files)];
	const chars = patches.flat().reduce((sum, { patch }) => sum + patch.text.length, 0);
	if (chars > PATCHES_MAX)
		throw invalid(
			"args",
			`The PR's patches are ${Math.ceil(chars / (1024 * 1024))} MiB in total; a review holds at most ${PATCHES_MAX / (1024 * 1024)} MiB.`,
		);
	return chord(async (ctx) => {
		const { found, stale } = await reviewsOf(here, workspace, read.pr, ctx);
		if (found !== undefined) return found;
		// Not ready and not opened on this worker now: an open that died; its write key is gone with it.
		for (const review of stale) await removeQuietly(here, workspace, review, context);
		const key = randomKey();
		const review = await makeAsAgents(
			here,
			workspace,
			ReviewKind,
			{
				name: `#${read.pr.number} ${read.pr.title}`.slice(0, 200),
				input: {
					pr: { ...read.pr, body: read.pr.body.slice(0, 65_536) },
					files,
					source: read.source,
					writer: await sha256(key),
				},
			},
			ctx,
		);
		try {
			const writer = await getThingWith(ReviewKind, review, "write", ctx);
			for (const batch of patches) await writer.addPatches({ key, patches: batch }, ctx);
			await writer.markReady({ key }, ctx);
		} catch (error) {
			await removeQuietly(here, workspace, review, context);
			throw error;
		}
		return { review, notes, ...reviewSummary(read.pr, files, read.source) };
	}, context);
}

/** The reviews of `pr` at its head in the place, as the agents can read them: a ready one, and those never ready. */
async function reviewsOf(
	here: SessionObjects["here"],
	workspace: WorkspaceId | undefined,
	pr: PullRequestRecord,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<{ readonly found: OpenAnswer | undefined; readonly stale: readonly ReviewId[] }> {
	const stale: ReviewId[] = [];
	const at = workspace ?? here.info.value.workspace;
	const list = await ctx.get(ThingsList, { workspace: at, kind: ReviewKind.name, from: "here" });
	const watched = await list.list.watch(ctx);
	const rows = watched.value.rows;
	await watched.stop();
	for (const row of rows) {
		if (!row.available || !row.ticks.includes("read")) continue;
		const review = idOf(ReviewKind, row);
		if (review === undefined) continue;
		const found = await getThingWith(ReviewKind, review, "read", ctx);
		const stored = found.pr.value;
		const same =
			stored.repo.toLowerCase() === pr.repo.toLowerCase() &&
			stored.number === pr.number &&
			stored.headSha === pr.headSha;
		if (!same) continue;
		if (!found.ready.value) {
			stale.push(review);
			continue;
		}
		const answer = { review, notes: [], ...reviewSummary(stored, found.files.value, found.source.value) };
		return { found: answer, stale };
	}
	return { found: undefined, stale };
}

/**
 * Removes a review whose patches can't all be stored, where the agents may, in a call scope of its own (the open's may
 * be cancelled); else it stays, never ready, until a later open of the same head removes it.
 */
async function removeQuietly(
	here: SessionObjects["here"],
	workspace: WorkspaceId | undefined,
	review: ReviewId,
	context: Context,
) {
	try {
		await chord(
			async (ctx) => {
				const place =
					workspace === undefined || workspace === here.info.value.workspace
						? here
						: await ctx.get(Workspace, { workspace });
				await place.removeThing?.({ thing: review }, ctx);
			},
			detached(context, AbortSignal.timeout(30_000)),
		);
	} catch {
		// The open's own failure is the one to report.
	}
}

const ReviewSummaryFields = {
	title: str(),
	url: str(),
	baseRef: str(),
	mergeBase: str(),
	headRef: str(),
	headSha: str(),
	source: str(),
	files: arr(
		obj({
			path: str(),
			previous: opt(str()),
			status: str(),
			additions: int(),
			deletions: int(),
			binary: bool(),
			hidden: opt(HiddenReasonSchema),
		}),
	),
};

const ReviewSummarySchema = obj(ReviewSummaryFields);

type ReviewSummary = Static<typeof ReviewSummarySchema>;

/** What open and files answer: the PR, its pinned range (base branch, merge base, head) and its files. */
function reviewSummary(pr: PullRequestRecord, files: readonly ReviewFileRecord[], source: string): ReviewSummary {
	return {
		title: pr.title,
		url: pr.url,
		baseRef: pr.baseRef,
		mergeBase: pr.mergeBase,
		headRef: pr.headRef,
		headSha: pr.headSha,
		source,
		files: files.map(summary),
	};
}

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
		structuredOutputSchema: ReviewSummarySchema,
		replay: "safe",
		execute: async ({ review }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const ref = await getThingWith(ReviewKind, review, "read", ctx);
					return reviewSummary(ref.pr.value, ref.files.value, ref.source.value);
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
	env: ExecutionEnv,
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
			env: RUN_ENV,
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
