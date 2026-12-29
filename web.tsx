// The review on the page: the pull request's title and pinned commits, and its files with the hidden ones apart.
import { Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CodeIcon, type ThingViewProps, thingPage, useMessages } from "@earendil-works/pi-roam/v1/web";
import { ReviewKind, ReviewView } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	thingPage(self, ReviewKind, {
		title: messages.message("kindTitle"),
		icon: CodeIcon,
		views: [
			{
				id: ReviewView,
				title: messages.message("view"),
				area: "main",
				component: ReviewScreen,
				read: ["pr", "files", "ready"],
			},
		],
	});
	self.contribute(Translations, messages.translations);
});

function ReviewScreen({ held }: ThingViewProps<typeof ReviewKind, ["pr", "files", "ready"]>) {
	const { pr, files, ready } = held.data;
	const { t } = useMessages(messages);
	const shown = files.filter((f) => f.hidden === undefined);
	const hidden = files.filter((f) => f.hidden !== undefined);
	return (
		<Stack gap="small">
			<Text>
				{pr.repo}#{pr.number} {pr.title}
			</Text>
			<Text>
				{pr.baseRef} → {pr.headRef} · {pr.headSha.slice(0, 10)}
			</Text>
			{!ready && <Text>{t("loading")}</Text>}
			<Text>{t("files", shown.length)}</Text>
			{shown.map((f) => (
				<Text key={f.path}>
					{f.path} +{f.additions} −{f.deletions}
				</Text>
			))}
			<Text>{t("hiddenFiles", hidden.length)}</Text>
			{hidden.map((f) => (
				<Text key={f.path}>
					{f.path} · {t("hiddenReason", f.hidden ?? "")}
				</Text>
			))}
		</Stack>
	);
}
