// Unified diffs as `git diff` and GitHub print them, split into one entry per file with its own text, counts and the
// signals the noise filter needs. Pure: every facet and the tests import it.

/** How a file changed. */
export type FileStatus = "added" | "modified" | "deleted" | "renamed" | "copied";

/** One file of a unified diff. */
export type FileDiff = {
	/** The path after the change (before it for a deleted file). */
	readonly path: string;
	/** The path before a rename or copy. */
	readonly previous: string | undefined;
	readonly status: FileStatus;
	readonly additions: number;
	readonly deletions: number;
	readonly binary: boolean;
	/** A generated-code marker in the first lines of the new file, or of the old one for a deleted file. */
	readonly generatedHeader: boolean;
	/** The file's part of the diff, from its `diff --git` line, ending in a newline. */
	readonly patch: string;
	readonly patchCut?: boolean;
};

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The lines a generated-code marker must be in. */
const GENERATED_HEADER_LINES = 5;

const GENERATED_MARKER =
	/Code generated .* DO NOT EDIT|@generated\b|\bthis file (is|was) (auto-?|automatically )?generated\b|\bauto-?generated\b.*\bdo not (edit|modify)\b/i;

/** Splits `text` into its files, in order. */
export function parseDiff(text: string): FileDiff[] {
	const files: FileDiff[] = [];
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	let start = -1;
	for (let i = 0; i <= lines.length; i++) {
		if (i === lines.length || lines[i]!.startsWith("diff --git ")) {
			if (start >= 0) files.push(parseFile(lines.slice(start, i)));
			start = i;
		}
	}
	return files;
}

function parseFile(lines: readonly string[]): FileDiff {
	const [oldHeader, newHeader] = splitGitHeader(lines[0]!.slice("diff --git ".length));
	let oldPath: string | undefined = oldHeader;
	let newPath: string | undefined = newHeader;
	let status: FileStatus = "modified";
	let binary = false;
	let additions = 0;
	let deletions = 0;
	let generatedHeader = false;
	let oldLine = 0;
	let newLine = 0;
	let inHunk = false;
	for (const line of lines.slice(1)) {
		const hunk = HUNK_HEADER.exec(line);
		if (hunk) {
			inHunk = true;
			oldLine = Number(hunk[1]);
			newLine = Number(hunk[2]);
			continue;
		}
		if (!inHunk) {
			if (line.startsWith("--- ")) oldPath = headerPath(line.slice(4), "a/");
			else if (line.startsWith("+++ ")) newPath = headerPath(line.slice(4), "b/");
			else if (line.startsWith("new file mode")) status = "added";
			else if (line.startsWith("deleted file mode")) status = "deleted";
			else if (line.startsWith("rename from ")) {
				status = "renamed";
				oldPath = unquote(line.slice("rename from ".length));
			} else if (line.startsWith("rename to ")) newPath = unquote(line.slice("rename to ".length));
			else if (line.startsWith("copy from ")) {
				status = "copied";
				oldPath = unquote(line.slice("copy from ".length));
			} else if (line.startsWith("copy to ")) newPath = unquote(line.slice("copy to ".length));
			else if (line.startsWith("Binary files ") || line === "GIT binary patch") binary = true;
			continue;
		}
		const kind = line[0];
		let number = 0;
		if (kind === "+") {
			additions++;
			number = newLine++;
		} else if (kind === "-") {
			deletions++;
			number = oldLine++;
		} else if (kind === " ") {
			number = newLine++;
			oldLine++;
		} else continue;
		if (number >= 1 && number <= GENERATED_HEADER_LINES && GENERATED_MARKER.test(line.slice(1)))
			generatedHeader = true;
	}
	if (newPath === undefined) status = "deleted";
	if (oldPath === undefined && status === "modified") status = "added";
	const path = newPath ?? oldPath ?? newHeader;
	const moved = status === "renamed" || status === "copied";
	return {
		path,
		previous: moved ? oldPath : undefined,
		status,
		additions,
		deletions,
		binary,
		generatedHeader,
		patch: `${lines.join("\n")}\n`,
	};
}

/** A `---`/`+++` path without its `a/`/`b/` prefix; none for `/dev/null`. */
function headerPath(raw: string, prefix: string): string | undefined {
	const path = unquote(raw.replace(/\t$/, ""));
	if (path === "/dev/null") return undefined;
	return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/**
 * The two paths of a `diff --git a/X b/Y` line. Only a fallback for files with no `---`/`+++` lines (binary or
 * mode-only changes): a path with " b/" in it is ambiguous there, so equal halves win.
 */
function splitGitHeader(header: string): [string, string] {
	const quoted = /^("(?:\\.|[^"\\])*") (.+)$/.exec(header);
	if (quoted) return [unquote(quoted[1]!).replace(/^a\//, ""), unquote(quoted[2]!).replace(/^b\//, "")];
	const quotedNew = header.lastIndexOf(' "b/');
	if (quotedNew >= 0)
		return [header.slice(0, quotedNew).replace(/^a\//, ""), unquote(header.slice(quotedNew + 1)).replace(/^b\//, "")];
	const s = header;
	if (s.length % 2 === 1) {
		const half = (s.length - 1) / 2;
		const a = s.slice(0, half).replace(/^a\//, "");
		const b = s.slice(half + 1).replace(/^b\//, "");
		if (a === b) return [a, b];
	}
	const at = s.lastIndexOf(" b/");
	if (at >= 0) return [s.slice(0, at).replace(/^a\//, ""), s.slice(at + 3)];
	return [s, s];
}

function unquote(path: string): string {
	if (!path.startsWith('"') || !path.endsWith('"')) return path;
	const bytes: number[] = [];
	const encoder = new TextEncoder();
	const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
	for (const token of path.slice(1, -1).match(/\\(?:[0-7]{1,3}|.)|[^\\]+/g) ?? []) {
		if (/^\\[0-7]/.test(token)) bytes.push(Number.parseInt(token.slice(1), 8));
		else if (token.startsWith("\\")) bytes.push(escapes[token[1]!] ?? token.charCodeAt(1));
		else bytes.push(...encoder.encode(token));
	}
	return new TextDecoder().decode(new Uint8Array(bytes));
}
