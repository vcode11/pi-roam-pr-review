// The user's `pr.reviews.json` on the server, read through Pi's config reader (`defineConfigFile`, `pi:writing-plugins`
// §5; the pattern of `plugins/commands/pi-keys-server.ts`): the Pi's own layer, live, each field checked on its own
// (`config.ts`) and every generation reported, so `pi-roam config check` names a bad field. The device policy's layer
// is reported and not applied: a review guide is a person's choice. The guide file it names is read on this server's
// machine at each load, so an edit to it needs no restart.

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import {
	configSourceText,
	contribute,
	type FacetHost,
	map,
	type PiRoamPrincipal,
	unknown,
} from "@earendil-works/pi-roam/v1";
import {
	type ConfigEntryReport,
	type ConfigState,
	configFile,
	defineConfigFile,
	type LayerRead,
} from "@earendil-works/pi-roam/v1/server";
import { cut, NO_USER, parseUserFile, type UserFile, type UserLevel } from "./config.ts";
import { reviewsPlugin } from "./plugin.ts";

const REPORTER = reviewsPlugin.id("config");

/** `pr.reviews.json`: fields arrive raw and are checked one by one, so one bad field never drops the file. */
export const ReviewsFile = defineConfigFile({
	name: "pr.reviews.json",
	format: "jsonc",
	schema: map(unknown()),
	display: { "/*": "present" },
	reporters: [REPORTER],
});

type FileState = ConfigState<Record<string, unknown>, Record<string, unknown>>;

/** The user's file as read now; `undefined` until the reader answered. */
export type UserFileNow = () => { readonly file: UserFile; readonly source?: string } | undefined;

/** Follows the file for this host's lifetime and reports each generation; answers the file as read now. */
export function serveUserFile(host: FacetHost<PiRoamPrincipal>): UserFileNow {
	let now: ReturnType<UserFileNow>;
	contribute(host, REPORTER, (own) => {
		const file = configFile(own, ReviewsFile);
		own.on(own.follow(file.attach), ({ value: state }) => {
			now = userFileOf(state.layers.pi);
			void reportOf(state, now?.file).then((entries) =>
				file.report({ generation: state.generation, reporter: REPORTER, entries }),
			);
		});
	});
	return () => now;
}

/** The user's level for a load: the file as read now, and the text of the guide it names, read now. */
export async function userLevel(read: UserFileNow): Promise<UserLevel> {
	const now = read();
	if (now === undefined) return NO_USER;
	const notes = now.file.problems.map((p) => `pr.reviews.json${p.at} ${p.text}`);
	const path = now.file.level.guide;
	if (path === undefined) return { level: now.file.level, notes };
	const text = await readGuide(path);
	if (typeof text !== "string") {
		notes.push(`The guide ${path} can't be read (${text.error}); the plugin's default guide is used.`);
		return { level: now.file.level, notes };
	}
	return { level: now.file.level, guide: { path, text: cut(text, notes, path) }, notes };
}

function userFileOf(layer: LayerRead<Record<string, unknown>>): ReturnType<UserFileNow> {
	const read = layer.kind === "read" ? layer : layer.kind === "unreadable" ? layer.held : undefined;
	if (read === undefined) return undefined;
	const source = read.sources[0]?.source;
	return { file: parseUserFile(read.value), ...(source === undefined ? {} : { source: configSourceText(source) }) };
}

/** Each skipped field, the guide file when it can't be read, a held layer, and a device policy that is not applied. */
async function reportOf(state: FileState, file: UserFile | undefined): Promise<ConfigEntryReport[]> {
	const entries: ConfigEntryReport[] = [];
	for (const problem of file?.problems ?? [])
		entries.push({ at: problem.at || "/", layer: "pi", status: "not-applied", text: problem.text });
	const guide = file?.level.guide;
	if (guide !== undefined) {
		const text = await readGuide(guide);
		if (typeof text !== "string")
			entries.push({ at: "/guide", layer: "pi", status: "not-applied", text: `can't be read (${text.error})` });
	}
	if (state.layers.pi.kind === "unreadable" && state.layers.pi.held !== undefined)
		entries.push({ at: "/", layer: "pi", status: "held", text: "its last good settings apply" });
	if (state.layers.admin.kind !== "absent")
		entries.push({
			at: "/",
			layer: "admin",
			status: "not-applied",
			text: "pr.reviews reads the Pi's own file only",
		});
	return entries;
}

/** The guide file's text, `~/` read as the home folder; why not, as an error code. */
async function readGuide(path: string): Promise<string | { readonly error: string }> {
	const full = path.startsWith("~/") ? `${homedir()}/${path.slice(2)}` : path;
	try {
		return await readFile(full, "utf8");
	} catch (error) {
		const code = (error as { code?: unknown }).code;
		return { error: typeof code === "string" ? code : "unreadable" };
	}
}
