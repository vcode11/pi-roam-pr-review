// The noise filter: which changed files a review hides by default, and why. Tests, lockfiles, generated code and
// assets are hidden; a person shows any of them from the review. Pure: every facet and the tests import it.

import type { FileDiff } from "./diff.ts";
import { compileGlob, type Glob, globMatches, matchGlob } from "./glob.ts";

export { globMatches };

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

// Go test helper packages such as `httptest`, without English words that end in "test". A project adds keep rules
// for its own names.
const TEST_PACKAGE = /^[a-z0-9_]+test$/;
const NOT_TEST_PACKAGE =
	/^(latest|contest|protest|attest|detest|greatest|fastest|shortest|smartest|softest|hottest|strictest|slightest)$/;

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
	// What decides how reviews run is never hidden: no rule, attribute or default may take it out of sight.
	if (isReviewSetting(path)) return undefined;
	if (rules.keep.some((glob) => globMatches(glob, path))) return undefined;
	if (rules.hide.some((glob) => globMatches(glob, path))) return "rule";
	if (LOCKFILE.test(path)) return "lockfile";
	if (file.binary || ASSET.test(path)) return "asset";
	if (GENERATED_PATH.test(path) || file.generatedHeader || attributes.generated(path)) return "generated";
	if (rules.tests === "hide" && isTestPath(path)) return "test";
	return undefined;
}

/** At most this many `linguist-generated` rules are read from a `.gitattributes`. */
const ATTRIBUTE_RULES_MAX = 2000;

/** The matching work one path may cost against a `.gitattributes` (path characters times pattern steps, all rules). */
const ATTRIBUTE_WORK_MAX = 5_000_000;

/**
 * The `linguist-generated` rules of a repository's root `.gitattributes`, the last match winning as in git. Invalid
 * patterns are skipped. Past `ATTRIBUTE_WORK_MAX` the rules stop applying (`exhausted`): files are then shown.
 */
export class Attributes {
	readonly #rules: readonly { readonly glob: Glob; readonly generated: boolean }[];
	#exhausted = false;

	constructor(text: string) {
		const rules: { glob: Glob; generated: boolean }[] = [];
		for (const line of text.split("\n")) {
			if (rules.length >= ATTRIBUTE_RULES_MAX) break;
			const [pattern, ...attrs] = line.trim().split(/\s+/);
			if (pattern === undefined || attrs.length === 0) continue;
			if (pattern.startsWith("#") || pattern.startsWith("[attr]") || pattern.startsWith('"')) continue;
			for (const attr of attrs) {
				const generated = GENERATED_ON.has(attr) ? true : GENERATED_OFF.has(attr) ? false : undefined;
				if (generated === undefined) continue;
				const glob = compileGlob(pattern);
				if (glob !== undefined) rules.push({ glob, generated });
			}
		}
		this.#rules = rules;
	}

	/** Whether some path was not fully checked because matching it cost too much. */
	get exhausted(): boolean {
		return this.#exhausted;
	}

	generated(path: string): boolean {
		let work = 0;
		for (let i = this.#rules.length - 1; i >= 0; i--) {
			const rule = this.#rules[i]!;
			work += (path.length + 1) * (rule.glob.steps.length + 1);
			if (work > ATTRIBUTE_WORK_MAX) {
				this.#exhausted = true;
				return false;
			}
			if (matchGlob(rule.glob, path)) return rule.generated;
		}
		return false;
	}
}

const GENERATED_ON = new Set(["linguist-generated", "linguist-generated=true"]);
const GENERATED_OFF = new Set(["-linguist-generated", "!linguist-generated", "linguist-generated=false"]);

/** Whether `path` is a file that decides how this repository's reviews run (the `.pi/` folder, `.gitattributes`). */
export function isReviewSetting(path: string): boolean {
	return path.startsWith(".pi/") || path === ".gitattributes";
}
