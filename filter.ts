// The noise filter: which changed files a review hides by default, and why. Tests, lockfiles, generated code and
// assets are hidden; a person shows any of them from the review. Pure: every facet and the tests import it.

import type { FileDiff } from "./diff.ts";

/** Why a file is hidden. */
export type HiddenReason = "test" | "lockfile" | "generated" | "asset" | "rule";

/** The filter's settings: extra glob patterns to hide or keep (keep wins), and whether tests are shown. */
export type FilterRules = {
	readonly hide: readonly string[];
	readonly keep: readonly string[];
	readonly tests: "hide" | "show";
};

export const DEFAULT_RULES: FilterRules = { hide: [], keep: [], tests: "hide" };

const TEST_PATH = new RegExp(
	[
		String.raw`_test\.(go|py|rs|sh|bzl|rego|cc|c|cpp|js|ts)$`,
		String.raw`_tests\.rs$`,
		String.raw`(^|/)tests\.rs$`,
		String.raw`\.(test|spec)\.[cm]?[jt]sx?$`,
		String.raw`\.test\.(sh|py|json|jsonc)$`,
		String.raw`(^|/)(test_[^/]*\.py|conftest\.py|\.env\.test)$`,
		String.raw`(^|/|_)test_(support|helpers?|utils?|fixtures?)\.[a-z]+$`,
		String.raw`(^|/)test[-_]?([Ss]upport|[Hh]elpers?|[Uu]tils?|[Ff]ixtures?|[Ss]etup)\.[a-z]+$`,
		String.raw`(^|/)(vitest|jest|playwright)\.(config|setup)\.[cm]?[jt]s$`,
		String.raw`\.golden$`,
		`(^|/)(tests?|__tests__|__mocks__|__fixtures__|testdata|fixtures|testutils?|testkit|testsupport|testhelpers?|fakes|e2e)/`,
	].join("|"),
);

// Go test helper packages such as `httptest`, without words that only end in "test".
const TEST_PACKAGE = /^[a-z0-9_]+test$/;
const NOT_TEST_PACKAGE = /(pen|at|dev|load)test$|^(la|con|pro|go|lib|pyunit)test$/;

const LOCKFILE = new RegExp(
	[
		String.raw`(^|/)(pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?|go\.sum|go\.work\.sum|MODULE\.bazel\.lock|Cargo\.lock|uv\.lock|poetry\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|flake\.lock|Package\.resolved)$`,
		String.raw`-lock\.json$|\.lock\.hcl$|\.lock$`,
	].join("|"),
);

const GENERATED_PATH = new RegExp(
	[
		String.raw`\.pb\.go$|\.connect\.go$|_pb2?\.py$|_pb2_grpc\.py$|_pb(\.d)?\.[jt]sx?$|\.pb\.[jt]s$`,
		String.raw`\.(gen|generated)\.[a-z]+$|_gen\.go$|(^|/)(generated|gen|__generated__|__snapshots__)/`,
		String.raw`\.snap$|\.min\.(js|css|html)$|\.(js|css)\.map$|\.tsbuildinfo$`,
		String.raw`(^|/)mock_[^/]*\.go$|_mock\.go$|(^|/)mocks/`,
	].join("|"),
);

const ASSET =
	/\.(svg|png|jpg|jpeg|gif|ico|webp|avif|woff2?|ttf|otf|eot|pdf|zip|tar|tgz|gz|bz2|7z|mp3|mp4|wav|mov|webm|wasm|jar|class|pyc|so|dylib|dll|exe|bin)$/i;

export function isTestPath(path: string): boolean {
	if (TEST_PATH.test(path)) return true;
	return path
		.split("/")
		.slice(0, -1)
		.some((dir) => TEST_PACKAGE.test(dir) && !NOT_TEST_PACKAGE.test(dir));
}

/** Why `file` is hidden under `rules` and the repository's `attributes`; none when it is shown. */
export function hiddenReason(file: FileDiff, rules: FilterRules, attributes: Attributes): HiddenReason | undefined {
	const { path } = file;
	if (rules.keep.some((glob) => globMatches(glob, path))) return undefined;
	if (rules.hide.some((glob) => globMatches(glob, path))) return "rule";
	if (LOCKFILE.test(path)) return "lockfile";
	if (file.binary || ASSET.test(path)) return "asset";
	if (GENERATED_PATH.test(path) || file.generatedHeader || attributes.generated(path)) return "generated";
	if (rules.tests === "hide" && isTestPath(path)) return "test";
	return undefined;
}

/** The `linguist-generated` rules of a repository's root `.gitattributes`, the last match winning as in git. */
export class Attributes {
	readonly #rules: readonly { readonly pattern: RegExp; readonly generated: boolean }[];

	constructor(text: string) {
		const rules: { pattern: RegExp; generated: boolean }[] = [];
		for (const line of text.split("\n")) {
			const fields = line.trim().split(/\s+/);
			const [pattern, ...attrs] = fields;
			if (pattern === undefined || attrs.length === 0) continue;
			if (pattern.startsWith("#") || pattern.startsWith("[attr]") || pattern.startsWith('"')) continue;
			for (const attr of attrs) {
				const generated = GENERATED_ON.has(attr) ? true : GENERATED_OFF.has(attr) ? false : undefined;
				if (generated !== undefined) rules.push({ pattern: attributePattern(pattern), generated });
			}
		}
		this.#rules = rules;
	}

	generated(path: string): boolean {
		for (let i = this.#rules.length - 1; i >= 0; i--) {
			const rule = this.#rules[i]!;
			if (rule.pattern.test(path)) return rule.generated;
		}
		return false;
	}
}

const GENERATED_ON = new Set(["linguist-generated", "linguist-generated=true"]);
const GENERATED_OFF = new Set(["-linguist-generated", "!linguist-generated", "linguist-generated=false"]);

/** A gitattributes pattern (gitignore rules without directory matches) as a regular expression on a path. */
function attributePattern(pattern: string): RegExp {
	const anchored = pattern.replace(/\/$/, "").includes("/");
	return new RegExp(`${anchored ? "^" : "(^|/)"}${globSource(pattern.replace(/^\//, ""))}$`);
}

/** Whether glob `glob` (`*`, `**`, `?`, `[...]`; a pattern without `/` matches in any folder) matches `path`. */
export function globMatches(glob: string, path: string): boolean {
	return attributePattern(glob).test(path);
}

function globSource(p: string): string {
	let out = "";
	for (let i = 0; i < p.length; i++) {
		const c = p[i]!;
		if (p.startsWith("**/", i)) {
			out += "(.*/)?";
			i += 2;
		} else if (p.startsWith("/**", i) && i + 3 === p.length) {
			out += "/.*";
			i += 2;
		} else if (p.startsWith("**", i)) {
			out += ".*";
			i++;
		} else if (c === "*") out += "[^/]*";
		else if (c === "?") out += "[^/]";
		else if (c === "[") {
			const end = p.indexOf("]", i + 1);
			if (end > i + 1) {
				const cls = p.slice(i + 1, end);
				out += `[${cls.startsWith("!") ? `^${cls.slice(1)}` : cls}]`;
				i = end;
			} else out += "\\[";
		} else out += c.replace(/[.+^${}()|\\]/g, "\\$&");
	}
	return out;
}
