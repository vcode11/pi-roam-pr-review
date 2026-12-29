// Glob patterns as gitattributes and the filter's rules write them, matched without backtracking: the pattern becomes a
// list of steps and a path is matched by moving a set of positions in the list one character at a time, so a match
// costs at most the path's length times the pattern's. Patterns come from a PR's author: invalid ones never match.

type Step =
	| { readonly kind: "char"; readonly char: string }
	| { readonly kind: "one" }
	| { readonly kind: "class"; readonly ranges: readonly (readonly [number, number])[]; readonly negated: boolean }
	| { readonly kind: "star" }
	| { readonly kind: "globstar" }
	| { readonly kind: "dirs" };

/** A pattern longer than this never matches. */
export const GLOB_MAX = 1024;

/** A compiled glob; `undefined` from `compileGlob` for an invalid pattern. */
export type Glob = { readonly steps: readonly Step[] };

/**
 * `pattern` compiled with gitignore's rules for a path relative to the repository's root: `*` and `?` stay in one
 * folder, `**` crosses folders, `[...]` is a class (`!` or `^` negates it), `\` escapes; a pattern without a `/` (but at
 * its end) matches in any folder, one with a leading `/` at the root only. `undefined` for an invalid pattern: empty,
 * past `GLOB_MAX`, ending in a lone `\`, or a class with a reversed range or a POSIX class (`[[:digit:]]`).
 */
export function compileGlob(pattern: string): Glob | undefined {
	if (pattern.length === 0 || pattern.length > GLOB_MAX) return undefined;
	const anchored = pattern.replace(/\/$/, "").includes("/");
	const p = pattern.replace(/^\//, "");
	const steps: Step[] = anchored ? [] : [{ kind: "dirs" }];
	for (let i = 0; i < p.length; i++) {
		const c = p[i]!;
		if (c === "*") {
			let end = i;
			while (p[end + 1] === "*") end++;
			const alone = end > i && (i === 0 || p[i - 1] === "/") && (end + 1 === p.length || p[end + 1] === "/");
			// `**` is special only as a whole folder name; any other run of stars is one `*`.
			if (alone && p[end + 1] === "/") {
				steps.push({ kind: "dirs" });
				end++;
			} else steps.push({ kind: alone ? "globstar" : "star" });
			i = end;
		} else if (c === "?") steps.push({ kind: "one" });
		else if (c === "\\") {
			if (i + 1 === p.length) return undefined;
			steps.push({ kind: "char", char: p[++i]! });
		} else if (c === "[") {
			const parsed = parseClass(p, i);
			if (parsed === "invalid") return undefined;
			if (parsed === undefined) steps.push({ kind: "char", char: "[" });
			else {
				steps.push(parsed.step);
				i = parsed.end;
			}
		} else steps.push({ kind: "char", char: c });
	}
	return { steps };
}

/** The class starting at `p[start]` (`[`) and the index of its `]`; none when unterminated; "invalid" for z-a or `[:`. */
function parseClass(
	p: string,
	start: number,
): { readonly step: Step & { kind: "class" }; readonly end: number } | undefined | "invalid" {
	let i = start + 1;
	const negated = p[i] === "!" || p[i] === "^";
	if (negated) i++;
	const ranges: [number, number][] = [];
	let first = true;
	while (i < p.length && (p[i] !== "]" || first)) {
		first = false;
		if (p[i] === "[" && p[i + 1] === ":") return "invalid";
		let lo = p[i]!;
		if (lo === "\\" && i + 1 < p.length) lo = p[++i]!;
		if (p[i + 1] === "-" && i + 2 < p.length && p[i + 2] !== "]") {
			let hi = p[i + 2]!;
			i += 2;
			if (hi === "\\" && i + 1 < p.length) hi = p[++i]!;
			if (hi.charCodeAt(0) < lo.charCodeAt(0)) return "invalid";
			ranges.push([lo.charCodeAt(0), hi.charCodeAt(0)]);
		} else ranges.push([lo.charCodeAt(0), lo.charCodeAt(0)]);
		i++;
	}
	if (i >= p.length) return undefined;
	return { step: { kind: "class", ranges, negated }, end: i };
}

/** Whether `glob` matches all of `path`. */
export function matchGlob(glob: Glob, path: string): boolean {
	const { steps } = glob;
	const n = steps.length;
	let current = new Uint8Array(n + 1);
	let next = new Uint8Array(n + 1);
	current[0] = 1;
	close(steps, current);
	for (let at = 0; at < path.length; at++) {
		const c = path[at]!;
		next.fill(0);
		let any = false;
		for (let s = 0; s < n; s++) {
			if (current[s] === 0) continue;
			const step = steps[s]!;
			switch (step.kind) {
				case "char":
					if (step.char === c) next[s + 1] = 1;
					break;
				case "one":
					if (c !== "/") next[s + 1] = 1;
					break;
				case "class":
					if (c !== "/" && inClass(step, c)) next[s + 1] = 1;
					break;
				case "star":
					if (c !== "/") next[s] = 1;
					break;
				case "globstar":
					next[s] = 1;
					break;
				case "dirs":
					next[s] = 1;
					if (c === "/") next[s + 1] = 1;
					break;
			}
		}
		close(steps, next);
		for (let s = 0; s <= n; s++) if (next[s] === 1) any = true;
		if (!any) return false;
		[current, next] = [next, current];
	}
	return current[n] === 1;
}

/** Adds to `set` the positions reached by matching nothing: past `*`, `**` and `**​/`. */
function close(steps: readonly Step[], set: Uint8Array): void {
	for (let s = 0; s < steps.length; s++) {
		const kind = steps[s]!.kind;
		if (set[s] === 1 && (kind === "star" || kind === "globstar" || kind === "dirs")) set[s + 1] = 1;
	}
}

function inClass(step: Step & { kind: "class" }, c: string): boolean {
	const code = c.charCodeAt(0);
	const hit = step.ranges.some(([lo, hi]) => code >= lo && code <= hi);
	return hit !== step.negated;
}

/** Whether glob text `pattern` matches `path`; an invalid pattern matches nothing. */
export function globMatches(pattern: string, path: string): boolean {
	const glob = compileGlob(pattern);
	return glob !== undefined && matchGlob(glob, path);
}
