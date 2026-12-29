// A review's settings, nearest wins: the plugin's defaults, the user's `pr.reviews.json` (`config-server.ts` reads it),
// then the repository's `.pi/review.md` (a guide added after the user's) and `.pi/review.json` (filter rules only), read
// at the PR's merge base, never its head: a PR's author must not choose the guide and rules its own review follows. Every field is checked on its own: a bad or unknown one is skipped and reported, never the whole
// file. Pure: the server, the worker and the tests import it.

import { arr, int, obj, oneOf, type Static, str } from "@earendil-works/pi-roam/v1";
import { DEFAULT_RULES, type FilterRules } from "./filter.ts";
import type { RunOutput } from "./github.ts";
import { compileGlob } from "./glob.ts";
import { DEFAULT_GUIDE, settingsSection } from "./guide.ts";

/** How often the agent asks the person a question: never, at some stops, or at every stop. */
export type Questions = "off" | "some" | "every";

/** How the walkthrough runs: its number of stops, the agent's questions, and the size past which a subagent writes it. */
export type WalkthroughSettings = {
	readonly stops: { readonly min: number; readonly max: number };
	readonly questions: Questions;
	readonly subagentLines: number;
};

export const DEFAULT_WALKTHROUGH: WalkthroughSettings = {
	stops: { min: 5, max: 7 },
	questions: "some",
	subagentLines: 300,
};

/** A guide file is cut past this many characters. */
export const GUIDE_MAX = 64 * 1024;

/** At most this many hide or keep rules per level. */
const RULES_MAX = 500;

/** At most this many stops a walkthrough setting may ask for (`STOPS_MAX` in the contract). */
const STOPS_LIMIT = 40;

/** What one level sets; a field it leaves out comes from the level below. */
export type Level = {
	readonly guide?: string;
	readonly filter?: {
		readonly hide?: readonly string[];
		readonly keep?: readonly string[];
		readonly tests?: "hide" | "show";
	};
	readonly walkthrough?: Partial<WalkthroughSettings>;
};

/** Why a field was skipped: where (a JSON pointer) and why, in words without its value. */
export type Problem = { readonly at: string; readonly text: string };

/** The user's file checked: what it sets, and the fields skipped. */
export type UserFile = { readonly level: Level; readonly problems: readonly Problem[] };

/** The user's level as a load uses it: the file checked, and its guide file's text (none: the plugin's guide). */
export type UserLevel = {
	readonly level: Level;
	readonly guide?: { readonly path: string; readonly text: string };
	/** What a reader of the review should know about the user's level, in words. */
	readonly notes: readonly string[];
};

export const NO_USER: UserLevel = { level: {}, notes: [] };

/** The repository's review files at the PR's merge base, as read (none: not in the repository). */
export type RepoFiles = { readonly json?: string; readonly guide?: string; readonly notes?: readonly string[] };

/** The repository's files a review reads at the merge base. */
export const REPO_JSON = ".pi/review.json";
export const REPO_GUIDE = ".pi/review.md";

/** A review's settings as stored: the effective guide, filter and walkthrough, where they came from, and problems. */
export const SettingsSchema = obj({
	guide: str({ max: 3 * GUIDE_MAX }),
	filter: obj({
		hide: arr(str({ max: 1024 }), { max: 2 * RULES_MAX }),
		keep: arr(str({ max: 1024 }), { max: 2 * RULES_MAX }),
		tests: oneOf("hide", "show"),
	}),
	walkthrough: obj({
		stops: obj({ min: int({ min: 1 }), max: int({ min: 1 }) }),
		questions: oneOf("off", "some", "every"),
		subagentLines: int({ min: 0 }),
	}),
	/** Changed lines of the shown files: past `subagentLines`, a subagent writes the walkthrough. */
	coreLines: int({ min: 0 }),
	sources: arr(str({ max: 4200 }), { max: 10 }),
	problems: arr(str({ max: 1000 }), { max: 100 }),
});
export type SettingsRecord = Static<typeof SettingsSchema>;

/** Checks the user's file: each known field on its own; unknown fields are reported and skipped. */
export function parseUserFile(raw: unknown): UserFile {
	const problems: Problem[] = [];
	if (!isObject(raw)) return { level: {}, problems: [{ at: "", text: "is not an object" }] };
	const level: { -readonly [K in keyof Level]: Level[K] } = {};
	for (const [key, value] of Object.entries(raw)) {
		if (key === "$schema") continue;
		if (key === "guide") {
			if (typeof value === "string" && value.trim() !== "" && (value.startsWith("~/") || value.startsWith("/")))
				level.guide = value;
			else problems.push({ at: "/guide", text: "is not a full path or a path starting with ~/" });
		} else if (key === "filter") {
			const filter = parseFilter(value, "/filter", problems);
			if (filter !== undefined) level.filter = filter;
		} else if (key === "walkthrough") {
			const walkthrough = parseWalkthrough(value, problems);
			if (walkthrough !== undefined) level.walkthrough = walkthrough;
		} else problems.push({ at: pointer("", key), text: "is not a setting of pr.reviews.json; skipped" });
	}
	return { level, problems };
}

/** Checks the repository's `.pi/review.json`: its `filter` only; other fields are reported and skipped. */
export function parseRepoJson(text: string): {
	readonly filter: NonNullable<Level["filter"]>;
	readonly problems: Problem[];
} {
	const problems: Problem[] = [];
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return { filter: {}, problems: [{ at: "", text: "is not valid JSON" }] };
	}
	if (!isObject(raw)) return { filter: {}, problems: [{ at: "", text: "is not an object" }] };
	let filter: NonNullable<Level["filter"]> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (key === "$schema") continue;
		if (key === "filter") filter = parseFilter(value, "/filter", problems) ?? {};
		else
			problems.push({
				at: pointer("", key),
				text: `is not read from ${REPO_JSON} (only filter is); skipped`,
			});
	}
	return { filter, problems };
}

/**
 * The effective settings: the defaults, then `user`, then the repository's `repo` files (its rules added to the user's,
 * its `tests` nearest; its guide after the user's). `coreLines`: the changed lines of the files shown under them.
 */
export function resolveSettings(user: UserLevel, repo: RepoFiles | undefined, base: string): Resolved {
	const problems: string[] = [...user.notes, ...(repo?.notes ?? [])];
	const sources: string[] = [user.guide === undefined ? "the plugin's default guide" : `guide: ${user.guide.path}`];
	let repoFilter: NonNullable<Level["filter"]> = {};
	if (repo?.json !== undefined) {
		const parsed = parseRepoJson(repo.json);
		repoFilter = parsed.filter;
		problems.push(...parsed.problems.map((p) => `${REPO_JSON}${p.at} ${p.text}`));
		sources.push(`${REPO_JSON} at the merge base ${base.slice(0, 10)}`);
	}
	const filter: FilterRules = {
		hide: [...(user.level.filter?.hide ?? DEFAULT_RULES.hide), ...(repoFilter.hide ?? [])],
		keep: [...(user.level.filter?.keep ?? DEFAULT_RULES.keep), ...(repoFilter.keep ?? [])],
		tests: repoFilter.tests ?? user.level.filter?.tests ?? DEFAULT_RULES.tests,
	};
	const walkthrough: WalkthroughSettings = { ...DEFAULT_WALKTHROUGH, ...user.level.walkthrough };
	let guide = user.guide?.text ?? DEFAULT_GUIDE;
	if (repo?.guide !== undefined && repo.guide.trim() !== "") {
		guide = `${guide.trimEnd()}\n\n## This repository's guide (${REPO_GUIDE})\n\n${cut(repo.guide, problems, REPO_GUIDE).trim()}\n`;
		sources.push(`${REPO_GUIDE} at the merge base ${base.slice(0, 10)}`);
	}
	return {
		filter,
		walkthrough,
		/** The stored record, once the shown files' lines are known. */
		record: (coreLines) => ({
			guide: `${guide.trimEnd()}\n\n${settingsSection(walkthrough, coreLines)}`,
			filter: { hide: [...filter.hide], keep: [...filter.keep], tests: filter.tests },
			walkthrough: { ...walkthrough, stops: { ...walkthrough.stops } },
			coreLines,
			sources,
			problems: problems.slice(0, 100).map((p) => p.slice(0, 1000)),
		}),
	};
}

export type Resolved = {
	readonly filter: FilterRules;
	readonly walkthrough: WalkthroughSettings;
	readonly record: (coreLines: number) => SettingsRecord;
};

/** The settings of a review stored before settings were: the plugin's defaults. */
export const DEFAULT_SETTINGS: SettingsRecord = resolveSettings(NO_USER, undefined, "").record(0);

/** A guide file's text, cut at `GUIDE_MAX` (said in `problems`). */
export function cut(text: string, problems: string[], name: string): string {
	if (text.length <= GUIDE_MAX) return text;
	problems.push(`${name} is longer than ${GUIDE_MAX} characters; the rest was cut.`);
	return text.slice(0, GUIDE_MAX);
}

/** Reads the repository's review files at the merge base through `show` (git show or GitHub's contents API). */
export async function readRepoFiles(show: (path: string) => Promise<RunOutput>): Promise<RepoFiles> {
	const notes: string[] = [];
	const one = async (path: string) => {
		const out = await show(path);
		if (out.exitCode !== 0) return undefined;
		if (out.cut) {
			notes.push(`${path} at the merge base is too large and was not read.`);
			return undefined;
		}
		return out.stdout;
	};
	const json = await one(REPO_JSON);
	const guide = await one(REPO_GUIDE);
	return {
		...(json === undefined ? {} : { json }),
		...(guide === undefined ? {} : { guide }),
		...(notes.length === 0 ? {} : { notes }),
	};
}

function parseFilter(value: unknown, at: string, problems: Problem[]): Level["filter"] | undefined {
	if (!isObject(value)) {
		problems.push({ at, text: "is not an object" });
		return undefined;
	}
	const filter: { hide?: string[]; keep?: string[]; tests?: "hide" | "show" } = {};
	for (const [key, field] of Object.entries(value)) {
		const here = pointer(at, key);
		if (key === "hide" || key === "keep") {
			const globs = parseGlobs(field, here, problems);
			if (globs !== undefined) filter[key] = globs;
		} else if (key === "tests") {
			if (field === "hide" || field === "show") filter.tests = field;
			else problems.push({ at: here, text: 'is not "hide" or "show"' });
		} else problems.push({ at: here, text: "is not a filter setting (hide, keep, tests); skipped" });
	}
	return filter;
}

function parseGlobs(value: unknown, at: string, problems: Problem[]): string[] | undefined {
	if (!Array.isArray(value)) {
		problems.push({ at, text: "is not a list of glob patterns" });
		return undefined;
	}
	const globs: string[] = [];
	for (const [index, glob] of value.entries()) {
		if (typeof glob === "string" && compileGlob(glob) !== undefined) globs.push(glob);
		else problems.push({ at: `${at}/${index}`, text: "is not a valid glob pattern; skipped" });
	}
	if (globs.length > RULES_MAX) {
		problems.push({ at, text: `holds more than ${RULES_MAX} patterns; the rest were skipped` });
		return globs.slice(0, RULES_MAX);
	}
	return globs;
}

function parseWalkthrough(value: unknown, problems: Problem[]): Partial<WalkthroughSettings> | undefined {
	const at = "/walkthrough";
	if (!isObject(value)) {
		problems.push({ at, text: "is not an object" });
		return undefined;
	}
	const walkthrough: { -readonly [K in keyof WalkthroughSettings]?: WalkthroughSettings[K] } = {};
	for (const [key, field] of Object.entries(value)) {
		const here = pointer(at, key);
		if (key === "stops") {
			const [min, max] = Array.isArray(field) && field.length === 2 ? field : [];
			if (isCount(min) && isCount(max) && min >= 1 && min <= max && max <= STOPS_LIMIT)
				walkthrough.stops = { min, max };
			else problems.push({ at: here, text: `is not [min, max] with 1 <= min <= max <= ${STOPS_LIMIT}` });
		} else if (key === "questions") {
			if (field === "off" || field === "some" || field === "every") walkthrough.questions = field;
			else problems.push({ at: here, text: 'is not "off", "some" or "every"' });
		} else if (key === "subagentLines") {
			if (isCount(field)) walkthrough.subagentLines = field;
			else problems.push({ at: here, text: "is not a whole number of lines (0 or more)" });
		} else
			problems.push({ at: here, text: "is not a walkthrough setting (stops, questions, subagentLines); skipped" });
	}
	return walkthrough;
}

function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `parent`'s JSON pointer with `key` added. */
function pointer(parent: string, key: string): string {
	return `${parent}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
}
