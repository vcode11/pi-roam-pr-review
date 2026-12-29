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
	type PiRoamPrincipal,
	str,
} from "@earendil-works/pi-roam/v1";
import { PATCHES_MAX, PatchList, PatchSchema, RepoPath } from "./contract.ts";
import { reviewsPlugin } from "./plugin.ts";

const Review = str({ min: 1, max: 200 });

/** Every review's patches, keyed by the review's thing id and the file's path. */
export const PatchesStore = reviewsPlugin.local("patches", {
	version: 1,
	params: {},
	members: {
		/** File `path`'s patch in review `review`; refused when it is not stored. */
		read: method(obj({ review: Review, path: RepoPath }), PatchSchema),
		/** Stores `patches` in review `review` (a path again replaces its patch); refused past `PATCHES_MAX` in all. */
		add: method(obj({ review: Review, patches: PatchList }), obj({ count: int(), chars: int() })),
		/** How many patches review `review` has stored, and their size. */
		stored: method(obj({ review: Review }), obj({ count: int(), chars: int() })),
		/** Removes review `review`'s patches. Safe to repeat. */
		clear: method(obj({ review: Review })),
	},
});

const Patches = reviewsPlugin.table("patches", {
	version: 1,
	columns: { review: str(), path: str(), text: str(), cut: bool() },
	key: ["review", "path"],
});

const Totals = reviewsPlugin.table("totals", {
	version: 1,
	columns: { review: str(), count: int(), chars: int() },
	key: ["review"],
});

/** Serves `PatchesStore` on `host`. */
export function servePatches(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(PatchesStore, (_params, self) => {
		const patches = self.table(Patches);
		const totals = self.table(Totals);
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
					return null;
				}, ctx),
		};
	});
}
