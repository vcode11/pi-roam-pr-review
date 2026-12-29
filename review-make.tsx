// The review's make form (`MakeProps`): the pull request (a link, owner/repo#n, or a number in the folder's
// repository) and, optionally, a checkout to read it from (none: the place's folder on its machine). The server reads
// the PR after the make; the review's view shows the progress.

import { InputRow, type MakeProps, RowList, useMakeState, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { ReviewInputRecord } from "./contract.ts";
import { parsePullRequestRef } from "./github.ts";
import { messages } from "./messages.ts";

export function ReviewMake({ onState, prefill }: MakeProps<ReviewInputRecord>) {
	const { t } = useMessages(messages);
	const [pr, setPr] = useState(prefill?.pr ?? "");
	const [folder, setFolder] = useState(prefill?.folder ?? "");
	useMakeState(onState, () => {
		const asked = pr.trim();
		if (asked === "") return { kind: "missing", line: t("makeMissing") };
		try {
			const ref = parsePullRequestRef(asked);
			const name = ref.repo === undefined ? `#${ref.number}` : `${ref.repo}#${ref.number}`;
			const where = folder.trim();
			return { kind: "ready", input: { pr: asked, ...(where === "" ? {} : { folder: where }) }, name };
		} catch {
			return { kind: "missing", line: t("makeNotPr") };
		}
	}, [pr, folder, t]);
	return (
		<div data-review-make="">
			<RowList>
				<InputRow
					autoFocus
					data={{ "data-review-make-pr": "" }}
					label={t("makePr")}
					onChange={setPr}
					placeholder="https://github.com/owner/repo/pull/123"
					value={pr}
				/>
				<InputRow
					data={{ "data-review-make-folder": "" }}
					description={t("makeFolderHint")}
					label={t("makeFolder")}
					onChange={setFolder}
					value={folder}
				/>
			</RowList>
		</div>
	);
}
