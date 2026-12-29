// Reading a review's PR on the server (`loadReview`): the machine and folder come from the make (none: the place's
// This device and its folder there), the caller's right to use the machine is checked as the machine rule says (a
// person needs Use, an agent Work: `checkMachine`), the PR is read with gh and git there (`github.ts`), filtered, and its
// files and patches stored. A second review of the same PR head in the place answers `duplicate` instead. One path for
// a page's make and an agent's `open`. The machine reach follows the Jupyter plugin's server (`reachThisDevice`).

import {
	type Caller,
	type Ctx,
	callerKeyOf,
	invalid,
	type PiRoamPrincipal,
	type Reference,
	type Self,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { Gives, placedFolder, Things } from "@earendil-works/pi-roam/v1/server";
import {
	checkMachine,
	MachineConnections,
	type MachineHost,
	type MachineKeep,
	machineAnswer,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { PlaceFoldersOf } from "@earendil-works/pi-roam/v1/server/files";
import { NO_USER, resolveSettings, type SettingsRecord, type UserLevel } from "./config.ts";
import {
	PATCH_MAX,
	PATCHES_MAX,
	type PatchRecord,
	type PullRequestRecord,
	type ReviewFileRecord,
	type ReviewId,
	type ReviewInputRecord,
	type StatusRecord,
} from "./contract.ts";
import type { FileDiff } from "./diff.ts";
import { Attributes, type FilterRules, hiddenReason, isReviewSetting } from "./filter.ts";
import { type PullRequestRead, type Run, readPullRequest } from "./github.ts";
import { capture } from "./run.ts";
import type { PatchesStore } from "./store.ts";

/** What a load writes: the review's values and its patches. */
export type LoadTarget = {
	readonly thing: ReviewId;
	readonly workspace: WorkspaceId;
	readonly caller: Caller;
	readonly self: Self<PiRoamPrincipal>;
	readonly input: ReviewInputRecord;
	readonly store: Reference<typeof PatchesStore>;
	readonly status: (status: StatusRecord, ctx: Ctx<PiRoamPrincipal>) => Promise<void>;
	/** Writes the PR's header as soon as gh answered it (its merge base not known yet: the base commit stands in). */
	readonly header: (pr: PullRequestRecord, ctx: Ctx<PiRoamPrincipal>) => Promise<void>;
	/** Writes the read PR and its files (no patch stored yet); the page lists them at once. */
	readonly write: (
		read: { pr: PullRequestRecord; files: ReviewFileRecord[]; source: "git" | "github"; settings: SettingsRecord },
		ctx: Ctx<PiRoamPrincipal>,
	) => Promise<void>;
	/** Says how many files (in order) have their patch stored; `done`: all of them, the review is ready. */
	readonly stored: (count: number, done: boolean, ctx: Ctx<PiRoamPrincipal>) => Promise<void>;
	/** The user's settings level, read at each load (none: the plugin's defaults). */
	readonly user?: () => Promise<UserLevel>;
	/** Reads the PR some other way than on the machine (tests). */
	readonly read?: ReadPullRequest;
	/** The handles a read on the machine uses, made where the review's object is built (`machinesFor`). */
	readonly machines?: Machines;
};

/** What reaching a machine as the caller needs: the things layer, the keeper's connections, the caller's answers. */
export type Machines = {
	readonly things: Reference<typeof Things>;
	readonly keep: () => MachineKeep;
	readonly answers: () => Readonly<Record<string, { readonly kind: string }>> | undefined;
};

/** The machine handles for `caller` in `workspace`; call it while the review's object is built (`self.get` there). */
export function machinesFor(self: Self<PiRoamPrincipal>, workspace: WorkspaceId, caller: Caller): Machines {
	const things = self.get(Things, {});
	const connections = self.registry(MachineConnections);
	const gives = self.get(Gives, { workspace, callerKey: callerKeyOf(caller) });
	return { things, keep: () => connections.value, answers: () => gives.answers.value };
}

/** Reads the PR a make asks for; `onMeta` hears its metadata as soon as it is known. */
export type ReadPullRequest = (
	input: ReviewInputRecord,
	ctx: Ctx<PiRoamPrincipal>,
	onMeta?: (pr: Omit<PullRequestRecord, "mergeBase">) => Promise<void>,
) => Promise<PullRequestRead>;

/** Patches go to the store in batches of at most this many characters. */
const BATCH_MAX = 512 * 1024;

/** Reads and stores the review's PR; answers how it stands after. */
export async function loadReview(target: LoadTarget, ctx: Ctx<PiRoamPrincipal>): Promise<StatusRecord> {
	const { input, thing, workspace, store } = target;
	try {
		await target.status({ kind: "loading", step: "Finding the machine and folder…" }, ctx);
		const user = (await target.user?.()) ?? NO_USER;
		const onMeta = async (pr: Omit<PullRequestRecord, "mergeBase">) => {
			await target.header(trimmed({ ...pr, mergeBase: pr.baseSha }), ctx);
			await target.status({ kind: "loading", stage: "header", step: "Reading the changed files…" }, ctx);
		};
		const read = await (target.read ?? readOnMachine(target))(input, ctx, onMeta);
		const attributes = new Attributes(read.attributes);
		const resolved = resolveSettings(user, read.repo, read.pr.mergeBase);
		const files = read.files.map((file) => fileRecord(file, attributes, resolved.filter));
		const settings = resolved.record(coreLines(files));
		const notes = [...read.notes];
		if (attributes.exhausted)
			notes.push(
				"Some paths cost too much to match against .gitattributes; they were not checked for linguist-generated.",
			);
		const changedSettings = files.filter((file) => isReviewSetting(file.path)).map((file) => file.path);
		if (changedSettings.length > 0)
			notes.push(
				`This PR changes ${changedSettings.slice(0, 5).join(", ")}: the rules and guide used are the merge base's (${read.pr.mergeBase.slice(0, 10)}), never the PR's own. Read these changes first: they would change how this repository's reviews run.`,
			);
		notes.push(...settings.problems.slice(0, 4));
		if (settings.problems.length > 4)
			notes.push(`${settings.problems.length - 4} more settings problems: see the review's settings.`);
		const batches = [...batchesOf(read.files)];
		const chars = batches.flat().reduce((sum, { patch }) => sum + patch.text.length, 0);
		if (chars > PATCHES_MAX)
			throw new Error(
				`The PR's patches are ${Math.ceil(chars / 2 ** 20)} MiB in total; a review holds at most ${PATCHES_MAX / 2 ** 20} MiB.`,
			);
		await store.clear({ review: thing }, ctx);
		await target.stored(0, false, ctx);
		await target.write({ pr: trimmed(read.pr), files, source: read.source, settings }, ctx);
		await target.status(
			{ kind: "loading", stage: "files", step: `Storing the diffs of ${files.length} files…` },
			ctx,
		);
		let count = 0;
		for (const batch of batches) {
			await store.add({ review: thing, patches: batch }, ctx);
			count += batch.length;
			await target.stored(count, false, ctx);
		}
		// Claimed only once stored: a failed load holds no head, and the review a duplicate points to is ready.
		const claimed = await store.claimHead({ workspace, head: headKey(read), review: thing }, ctx);
		if (claimed.of !== undefined) {
			await store.clear({ review: thing }, ctx);
			await target.stored(0, false, ctx);
			const duplicate: StatusRecord = { kind: "duplicate", of: claimed.of, notes };
			await target.status(duplicate, ctx);
			return duplicate;
		}
		await target.stored(count, true, ctx);
		const ready: StatusRecord = { kind: "ready", notes };
		await target.status(ready, ctx);
		return ready;
	} catch (error) {
		// A cancelled load (its caller left) writes nothing: the review stays loading, and the next load starts over.
		if (ctx.abortSignal?.aborted) throw error;
		const failed: StatusRecord = { kind: "failed", error: words(error) };
		await target.status(failed, ctx).catch(() => undefined);
		return failed;
	}
}

/** `pr` within the stored bounds. */
function trimmed(pr: PullRequestRecord): PullRequestRecord {
	return { ...pr, body: pr.body.slice(0, 65_536), title: pr.title.slice(0, 1000) };
}

/** Reads the PR with gh and git on the machine, as the caller, in the make's folder or the place's. */
function readOnMachine(target: LoadTarget): ReadPullRequest {
	return async (input, ctx, onMeta) => {
		const host = await reachAsCaller(target)(input.machine as MachineId | undefined, ctx);
		const folder = await folderOn(
			host,
			input.folder ?? (await placeFolder(target.workspace, host.machine, ctx)) ?? host.home,
			ctx,
		);
		const run: Run = (argv, options) => capture(host.env, folder, argv, options, ctx);
		await target.status({ kind: "loading", step: `Reading ${input.pr} with gh and git in ${folder}…` }, ctx);
		return readPullRequest(run, input.pr, onMeta);
	};
}

/** The machine reached as the caller: `machine`, or the place's This device; refused where the caller may not use it. */
function reachAsCaller(target: LoadTarget) {
	return async (
		asked: MachineId | undefined,
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<MachineHost & { machine: MachineId }> => {
		const { workspace, caller, machines } = target;
		if (machines === undefined) throw invalid("args", "This server reaches no machines.");
		const { things } = machines;
		const machine = asked ?? thisDevice(machines);
		if (machine === undefined) throw invalid("args", 'No "This device" machine is available here: give a machine.');
		checkMachine(machine, caller, await machineAnswer(things, workspace, machine, caller, ctx));
		const host = await reachMachine(things, machines.keep(), workspace, machine, ctx);
		if (host === undefined) throw invalid("args", `The machine ${machine} can't be reached now.`);
		return { ...host, machine };
	};
}

/** The place's This device, as the caller sees it there. */
function thisDevice(machines: Machines): MachineId | undefined {
	const answers = machines.answers() ?? {};
	for (const [id, entry] of Object.entries(answers)) if (entry.kind === ThisDevice.name) return id as MachineId;
	return undefined;
}

/** `folder` as the machine places it (a full path, `~` and links resolved); refused where it can't be. */
async function folderOn(host: MachineHost, folder: string, ctx: Ctx<PiRoamPrincipal>): Promise<string> {
	const placed = await placedFolder(host.env, folder, ctx);
	if (!placed.ok) throw invalid("args", `${folder} can't be used on the machine: ${placed.error.message}`);
	return placed.value;
}

/** The place's first folder on `machine`; none where it has none. */
async function placeFolder(workspace: WorkspaceId, machine: MachineId, ctx: Ctx<PiRoamPrincipal>) {
	try {
		const folders = (await ctx.get(PlaceFoldersOf, { workspace, machine })).folders.value;
		return folders[0];
	} catch {
		return undefined;
	}
}

/** The PR head a review is of, for the one-review-per-head index. */
export function headKey(read: PullRequestRead): string {
	return `${read.pr.repo.toLowerCase()}#${read.pr.number}@${read.pr.headSha}`;
}

/** The changed lines of the files a review shows. */
function coreLines(files: readonly ReviewFileRecord[]): number {
	return files.reduce((sum, file) => (file.hidden === undefined ? sum + file.additions + file.deletions : sum), 0);
}

function fileRecord(file: FileDiff, attributes: Attributes, rules: FilterRules): ReviewFileRecord {
	const hidden = hiddenReason(file, rules, attributes);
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

function* batchesOf(files: readonly FileDiff[]): Generator<{ path: string; patch: PatchRecord }[]> {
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

function words(error: unknown): string {
	const text = error instanceof Error ? error.message : String(error);
	return text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
}
