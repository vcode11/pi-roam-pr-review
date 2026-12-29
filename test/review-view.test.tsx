// The review's view on page stand-ins: a hidden file opens its diff in place, lines carry their numbers on each side
// across hunks, changed words are marked, and split pairs a removed line beside the added one that replaced it.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { DEFAULT_SETTINGS } from "../config.ts";
import {
	type CommentRecord,
	type FocusRecord,
	type MarkRecord,
	type NoteRecord,
	type PersonViewRecord,
	type PullRequestRecord,
	type ReviewFileRecord,
	ReviewKind,
	ReviewView,
	type StatusRecord,
	type StopRecord,
} from "../contract.ts";
import { selectionOf } from "../live-state.ts";
import reviewWeb from "../web.tsx";

const PATCH = `diff --git a/x_test.go b/x_test.go
--- a/x_test.go
+++ b/x_test.go
@@ -3,4 +3,5 @@ func a() {
 	one
-	two := 2
+	two := 3
+	three
 	four
@@ -40,2 +41,2 @@ func b() {
-	old
+	new
`;

let page: PageStandIns;
let status: ReturnType<typeof standInValue<StatusRecord>>;
let loads = 0;
let focus: ReturnType<typeof standInValue<FocusRecord>>;

/** The hidden test file's row, once drawn. */
function hiddenRow(): Promise<HTMLElement> {
	return waitFor(() => {
		const row = document.querySelector<HTMLElement>('[data-review-hidden-path="x_test.go"]');
		assert.ok(row);
		return row;
	});
}

/** The agent's next go, as a page open before it sees it. */
function goAgain() {
	focus.set({ ...focus.value, seq: focus.value.seq + 1 });
}

beforeEach(async () => {
	const pi = ids.workspace("pi");
	const review = ids.thing("review", ReviewKind);
	const pr = standInValue<PullRequestRecord>({
		repo: "o/r",
		number: 7,
		title: "Fix the thing",
		url: "https://github.com/o/r/pull/7",
		author: "ann",
		body: "",
		draft: true,
		baseRef: "main",
		headRef: "fix",
		baseSha: "a".repeat(40),
		headSha: "b".repeat(40),
		mergeBase: "c".repeat(40),
	});
	const files = standInValue<ReviewFileRecord[]>([
		{ path: "x.go", status: "modified", additions: 1, deletions: 1, binary: false },
		{ path: "x_test.go", status: "modified", additions: 3, deletions: 2, binary: false, hidden: "test" },
	]);
	const ready = standInValue(true);
	status = standInValue<StatusRecord>({ kind: "ready" });
	const madeByYou = standInValue(true);
	const marks = standInValue<MarkRecord[]>([]);
	const comments = standInValue<CommentRecord[]>([]);
	const you = standInValue("person:ann");
	const canSend = standInValue(true);
	const stored = standInValue(2);
	const overview = standInValue("");
	const tourWriting = standInValue(false);
	const source = standInValue<"git" | "github">("git");
	const tour = standInValue<StopRecord[]>([
		{
			title: "The new value",
			anchor: { path: "x_test.go", side: "new", line: 4 },
			highlights: [{ path: "x_test.go", side: "new", line: 4, start: 1, end: 4, tone: "risk" }],
			note: "Why **3**",
		},
	]);
	focus = standInValue<FocusRecord>({
		seq: 1,
		stop: 0,
		anchor: { path: "x_test.go", side: "new", line: 4 },
		highlights: [{ path: "x_test.go", side: "new", line: 4, start: 1, end: 4, tone: "risk" }],
	});
	const notes = standInValue<NoteRecord[]>([
		{ id: "n1", anchor: { path: "x_test.go", side: "new", line: 5 }, markdown: "A note under five" },
	]);
	const people = standInValue<Record<string, PersonViewRecord>>({});
	const settings = standInValue(DEFAULT_SETTINGS);
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: review, kind: ReviewKind.name, name: "Review", ticks: ["read", "write"] }],
			},
			serve: [
				standIn(ReviewKind, ({ self }) => ({
					pr: () => pr.watch(self),
					files: () => files.watch(self),
					ready: () => ready.watch(self),
					source: () => source.watch(self),
					tour: () => tour.watch(self),
					focus: () => focus.watch(self),
					notes: () => notes.watch(self),
					people: () => people.watch(self),
					settings: () => settings.watch(self),
					setTour: async () => null,
					go: async () => 1,
					highlight: async () => null,
					note: async () => "n2",
					here: async () => null,
					patch: async () => ({ text: PATCH, cut: false }),
					status: () => status.watch(self),
					madeByYou: () => madeByYou.watch(self),
					marks: () => marks.watch(self),
					mark: async () => "m1",
					unmark: async () => null,
					comments: () => comments.watch(self),
					comment: async () => "c1",
					reply: async () => "r1",
					dropDraft: async () => null,
					removeComment: async () => null,
					you: () => you.watch(self),
					canSend: () => canSend.watch(self),
					stored: () => stored.watch(self),
					overview: () => overview.watch(self),
					tourWriting: () => tourWriting.watch(self),
					setOverview: async () => null,
					askTour: async () => null,
					send: async () => 0,
					resolve: async () => null,
					load: async () => {
						loads += 1;
						return { kind: "ready" as const };
					},
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "pr.reviews", facet: reviewWeb }],
			address: `/w/${pi}/t/${review}?view=${ReviewView}`,
		},
		context,
	);
	function Page() {
		return <PageView current page={usePageView()} />;
	}
	page.render(<Page />);
});

afterEach(() => page.close(context));

it("opens a hidden file's diff in place when the agent goes there, numbered on each side across hunks, with the changed words marked", async () => {
	const row = await hiddenRow();
	assert.match(row.textContent ?? "", /test/);
	goAgain();
	assert.ok(page.screen.getByText("1 file"));
	await waitFor(() => assert.equal(row.getAttribute("aria-expanded"), "true"));
	const section = await waitFor(() => {
		const found = document.querySelector('[data-review-path="x_test.go"]');
		assert.ok(found?.querySelector('[data-line-new="41"]'));
		return found!;
	});
	const kept = section.querySelector('[data-line-old="5"]')!;
	assert.equal(kept.getAttribute("data-line-new"), "6");
	assert.equal(section.querySelector('[data-line-old="40"]')?.getAttribute("data-change"), "remove");
	assert.deepEqual(
		[...section.querySelectorAll("mark:not([data-tone])")].map((mark) => mark.textContent),
		["2", "3"],
	);
});

it("pairs each removed line beside the added line that replaced it in split", async () => {
	const row = await hiddenRow();
	goAgain();
	await waitFor(() => assert.equal(row.getAttribute("aria-expanded"), "true"));
	await waitFor(() => assert.ok(document.querySelector('[data-review-path="x_test.go"] [data-line-new="41"]')));
	await page.user.click(document.querySelector('[data-review-layout="split"]')!);
	await waitFor(() => {
		const left = document.querySelector('[data-review-path="x_test.go"] [data-side="old"][data-line-old="4"]');
		assert.ok(left);
		assert.equal(left.nextElementSibling?.getAttribute("data-line-new"), "4");
		const lone = document.querySelector('[data-review-path="x_test.go"] [data-line-new="5"]');
		assert.equal(lone?.previousElementSibling?.getAttribute("data-change"), "empty");
	});
});

it("follows the agent's go into a hidden file, marks the exact columns, and draws the note under its line", async () => {
	await hiddenRow();
	goAgain();
	const section = await waitFor(() => {
		const found = document.querySelector('[data-review-path="x_test.go"]');
		assert.ok(found?.querySelector('[data-line-new="4"]'));
		return found!;
	});
	const mark = section.querySelector('[data-line-new="4"] mark[data-tone="risk"]');
	assert.equal(mark?.textContent, "two");
	const row5 = section.querySelector('[data-line-new="5"]')!;
	assert.match(row5.nextElementSibling?.textContent ?? "", /A note under five/);
	assert.ok(page.screen.getByText("Stop 1 of 1"));
	assert.ok(page.screen.getByText("The new value"));
});

it("shows why a load failed, and Try again loads it once more", async () => {
	loads = 0;
	status.set({ kind: "failed", error: "gh: To get started with GitHub CLI, please run: gh auth login" });
	await page.screen.findByText(/gh auth login/);
	await page.user.click(page.screen.getByRole("button", { name: "Try again" }));
	await waitFor(() => assert.equal(loads, 1));
});

it("counts a selection's columns in the line's code alone, not in the words a screen reader hears before it", async () => {
	await hiddenRow();
	goAgain();
	const row = await waitFor(() => {
		const found = document.querySelector('[data-review-path="x_test.go"] [data-line-new="4"]');
		assert.ok(found?.querySelector("[data-code]"));
		return found!;
	});
	assert.match(row.textContent ?? "", /added/);
	const code = row.querySelector("[data-code]")!;
	const text = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
	const nodes: Text[] = [];
	for (let node = text.nextNode(); node !== null; node = text.nextNode()) nodes.push(node as Text);
	// "\ttwo := 3": select "two".
	const at = (offset: number) => {
		let left = offset;
		for (const node of nodes) {
			if (left <= node.length) return [node, left] as const;
			left -= node.length;
		}
		throw new Error("offset past the line");
	};
	const range = document.createRange();
	range.setStart(...at(1));
	range.setEnd(...at(4));
	const root = document.querySelector("[data-review-screen]") as HTMLElement;
	const selection = selectionOf(root, range, range.toString());
	assert.deepEqual(
		selection && [selection.path, selection.side, selection.line, selection.start, selection.end, selection.text],
		["x_test.go", "new", 4, 1, 4, "two"],
	);
});
