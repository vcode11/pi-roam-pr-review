// The reviews' patches on the server (`PatchesStore`): one row per review and file, and one per review with its count
// and size, so a batch writes only its own rows. Rows live as long as the review (the kind's `deleted` clears them). It
// checks no caller: the review kind's object does.

import {
	bool,
	eq,
	type FacetHost,
	int,
	invalid,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
} from "@earendil-works/pi-roam/v1";
import { PATCHES_MAX, PatchList, PatchSchema, RepoPath, ReviewId } from "./contract.ts";
import { reviewsPlugin } from "./plugin.ts";

/** Every review's patches, keyed by the review's thing id and the file's path. */
export const PatchesStore = reviewsPlugin.local("patches", {
	version: 1,
	params: {},
	members: {
		/** File `path`'s patch in review `review`; refused when it is not stored. */
		read: method(obj({ review: ReviewId, path: RepoPath }), PatchSchema),
		/** Stores `patches` in review `review` (a path again replaces its patch); refused past `PATCHES_MAX` in all. */
		add: method(obj({ review: ReviewId, patches: PatchList }), obj({ count: int(), chars: int() })),
		/** How many patches review `review` has stored, and their size. */
		stored: method(obj({ review: ReviewId }), obj({ count: int(), chars: int() })),
		/** Removes review `review`'s patches and its place in the head index. Safe to repeat. */
		clear: method(obj({ review: ReviewId })),
		/**
		 * Gives review `review` the PR head `head` in `workspace`; answers the review that has it already (none: it is
		 * `review`'s now). One review per PR head per place.
		 */
		claimHead: method(obj({ workspace: str(), head: str(), review: ReviewId }), obj({ of: opt(ReviewId) })),
	},
});

const Patches = reviewsPlugin.table("patches", {
	version: 1,
	columns: { review: ReviewId, path: str(), text: str(), cut: bool() },
	key: ["review", "path"],
});

/** Which review holds each PR head (`owner/repo#n@sha`, lower case) in each place. */
const Heads = reviewsPlugin.table("heads", {
	version: 1,
	columns: { workspace: str(), head: str(), review: ReviewId },
	key: ["workspace", "head"],
});

const Totals = reviewsPlugin.table("totals", {
	version: 1,
	columns: { review: ReviewId, count: int(), chars: int() },
	key: ["review"],
});

/** Serves `PatchesStore` on `host`. */
export function servePatches(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(PatchesStore, (_params, self) => {
		const patches = self.table(Patches);
		const totals = self.table(Totals);
		const heads = self.table(Heads);
		return {
			read: ({ review, path }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(patches, { review, path });
					if (row === undefined) throw invalid("args", `The patch of ${path} is not stored yet.`);
					return { text: row.text, cut: row.cut };
				}, ctx),
			add: ({ review, patches: added }, ctx) =>
				self.tx(async (tx) => {
					const total = (await tx.get(totals, { review })) ?? { review, count: 0, chars: 0 };
					let { count, chars } = total;
					for (const { path, patch } of added) {
						const old = await tx.get(patches, { review, path });
						if (old !== undefined) {
							count--;
							chars -= old.text.length;
						}
						count++;
						chars += patch.text.length;
						if (chars > PATCHES_MAX)
							throw invalid(
								"args",
								`The PR's patches are larger than ${PATCHES_MAX / (1024 * 1024)} MiB in total; it is too large to review here.`,
							);
						tx.put(patches, { review, path, text: patch.text, cut: patch.cut });
					}
					tx.put(totals, { review, count, chars });
					return { count, chars };
				}, ctx),
			stored: ({ review }, ctx) =>
				self.tx(async (tx) => {
					const total = await tx.get(totals, { review });
					return { count: total?.count ?? 0, chars: total?.chars ?? 0 };
				}, ctx),
			clear: ({ review }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(patches, (row) => eq(row.review, review));
					tx.delete(totals, { review });
					tx.deleteWhere(heads, (row) => eq(row.review, review));
					return null;
				}, ctx),
			claimHead: ({ workspace, head, review }, ctx) =>
				self.tx(async (tx) => {
					const held = await tx.get(heads, { workspace, head });
					if (held !== undefined && held.review !== review) return { of: held.review };
					tx.put(heads, { workspace, head, review });
					return {};
				}, ctx),
		};
	});
}
