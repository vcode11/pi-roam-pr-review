// The diff view's rows: numbering across hunks, split pairing, word changes, and pieces.
import assert from "node:assert/strict";
import { it } from "node:test";
import { anchorProblem, lineIndex } from "../anchors.ts";
import { changedWords, type LineRow, pieces, readPatch, splitRows, wordRanges } from "../lines.ts";

const PATCH = `diff --git a/x.go b/x.go
index 1..2 100644
--- a/x.go
+++ b/x.go
@@ -3,4 +3,5 @@ func a() {
 	one
-	two := 2
+	two := 3
+	three
 	four
@@ -40,2 +41,2 @@ func b() {
-	old
+	new
\\ No newline at end of file
`;

it("numbers lines on each side across hunks and keeps each side's code apart", () => {
	const patch = readPatch(PATCH);
	const lines = patch.rows.filter((row): row is LineRow => row.kind === "line");
	assert.deepEqual(
		lines.map((row) => [row.change, row.old, row.new]),
		[
			["same", 3, 3],
			["remove", 4, undefined],
			["add", undefined, 4],
			["add", undefined, 5],
			["same", 5, 6],
			["remove", 40, undefined],
			["add", undefined, 41],
		],
	);
	assert.deepEqual(patch.old, ["\tone", "\ttwo := 2", "\tfour", "\told"]);
	assert.deepEqual(patch.new, ["\tone", "\ttwo := 3", "\tthree", "\tfour", "\tnew"]);
	assert.equal(lines.at(-1)!.noNewline, true);
	assert.equal(lines.at(-2)!.noNewline, false);
	assert.equal(patch.rows[0]!.kind === "hunk" && patch.rows[0]!.section, "func a() {");
});

it("pairs a run of removed lines beside the added run after it, and never across a kept line", () => {
	const patch = readPatch(PATCH);
	const pairs = splitRows(patch.rows).map((row) => (row.kind === "hunk" ? "hunk" : [row.left, row.right]));
	assert.deepEqual(pairs, ["hunk", [1, 1], [2, 3], [undefined, 4], [5, 5], "hunk", [7, 8]]);
});

it("marks only the changed words of a changed pair, and nothing on a rewritten line", () => {
	const patch = readPatch(PATCH);
	const words = changedWords(patch.rows);
	assert.deepEqual(words.get(2), [[8, 9]]);
	assert.deepEqual(words.get(3), [[8, 9]]);
	assert.equal(words.has(4), false);
	assert.equal(wordRanges("return compute(a, b)", "throw new Error('x')"), undefined);
	assert.deepEqual(wordRanges("call(a + b)", "call(x - y)"), [[[5, 10]], [[5, 10]]]);
	assert.deepEqual(wordRanges("V *eV     `json:x`", "V *eWV    `json:x`"), [[[3, 5]], [[3, 6]]]);
});

it("cuts a line at token, word and highlight bounds without losing or repeating text", () => {
	const text = "\ttwo := 3";
	const tokens = [
		{ content: "\t" },
		{ content: "two", color: "#a" },
		{ content: " := ", color: "#b" },
		{ content: "3", color: "#c" },
	];
	const cut = pieces(text, tokens, [[6, 9]]);
	assert.equal(cut.map((piece) => piece.text).join(""), text);
	assert.deepEqual(
		cut.map((piece) => [piece.at, piece.text, piece.word, piece.tone]),
		[
			[0, "\t", false, undefined],
			[1, "two", false, undefined],
			[4, " :", false, undefined],
			[6, "= ", true, undefined],
			[8, "3", true, undefined],
		],
	);
	assert.deepEqual(pieces("plain", undefined, undefined), [
		{ at: 0, text: "plain", color: undefined, word: false, tone: undefined },
	]);
	const marked = pieces(text, tokens, undefined, [{ start: 2, end: 6, tone: "risk" }]);
	assert.equal(marked.map((piece) => piece.text).join(""), text);
	assert.deepEqual(
		marked.filter((piece) => piece.tone === "risk").map((piece) => [piece.text, piece.color]),
		[
			["wo", "#a"],
			[" :", "#b"],
		],
	);
});

it("refuses an anchor across the gap between two hunks, since the diff never shows those lines", () => {
	const index = lineIndex(PATCH);
	assert.equal(anchorProblem(index, { path: "x.go", side: "new", line: 3, endLine: 6 }), undefined);
	assert.match(
		anchorProblem(index, { path: "x.go", side: "new", line: 6, endLine: 41 }) ?? "",
		/no line 7 on the new side/,
	);
});
