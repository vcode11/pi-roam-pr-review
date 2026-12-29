import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { type PullRequestRecord, type ReviewFileRecord, ReviewKind, ReviewView } from "../contract.ts";
import reviewWeb from "../web.tsx";

it("shows hidden files with their reason instead of including them in the core file count", async () => {
	const pi = ids.workspace("pi");
	const review = ids.thing("review", ReviewKind);
	const pr = standInValue<PullRequestRecord>({
		repo: "o/r",
		number: 7,
		title: "Fix",
		url: "https://github.com/o/r/pull/7",
		author: "ann",
		body: "",
		draft: false,
		baseRef: "main",
		headRef: "fix",
		baseSha: "a".repeat(40),
		headSha: "b".repeat(40),
		mergeBase: "c".repeat(40),
	});
	const files = standInValue<ReviewFileRecord[]>([
		{ path: "x.go", status: "modified", additions: 1, deletions: 1, binary: false },
		{ path: "x_test.go", status: "modified", additions: 1, deletions: 0, binary: false, hidden: "test" },
	]);
	const ready = standInValue(true);
	const source = standInValue<"git" | "github">("git");
	const page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: review, kind: ReviewKind.name, name: "Review", ticks: ["read"] }],
			},
			serve: [
				standIn(ReviewKind, ({ self }) => ({
					pr: () => pr.watch(self),
					files: () => files.watch(self),
					ready: () => ready.watch(self),
					source: () => source.watch(self),
					patch: async () => ({ text: "", cut: false }),
					addPatches: async () => null,
					markReady: async () => null,
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "pr.reviews", facet: reviewWeb }],
			address: `/w/${pi}/t/${review}?view=${ReviewView}`,
		},
		context,
	);
	try {
		function Page() {
			return <PageView current page={usePageView()} />;
		}
		page.render(<Page />);
		await page.screen.findByText("x_test.go · test");
		assert.ok(page.screen.getByText("1 file"));
		assert.ok(page.screen.getByText("1 hidden file"));
		assert.ok(page.screen.getByText("x.go +1 −1"));
	} finally {
		await page.close(context);
	}
});
