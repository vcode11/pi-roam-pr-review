// The plugin's page facet: the review kind's view (the session's side tab and the full view) and its words.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CodeIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { askParts } from "./ask.tsx";
import { ReviewKind, ReviewView } from "./contract.ts";
import { messages } from "./messages.ts";
import { ReviewMake } from "./review-make.tsx";
import { ReviewScreen } from "./review-view.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, ReviewKind, {
		title: messages.message("kindTitle"),
		icon: CodeIcon,
		make: { component: ReviewMake },
		views: [
			{
				id: ReviewView,
				title: messages.message("view"),
				area: "main",
				component: ReviewScreen,
				read: ["status", "ready"],
			},
		],
	});
	askParts(self);
	self.contribute(Translations, messages.translations);
});
