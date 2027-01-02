import type { Locator } from "@playwright/test";

/** Inspect computed geometry only. The caller must not serialize the transient identity list. */
export async function sampleMathFirstWindowLandmarks(pane: Locator, flat: boolean) {
	return pane.evaluate((panel, isFlat) => {
		const view = panel.getBoundingClientRect();
		const boxes = (selector: string) =>
			Array.from(panel.querySelectorAll<HTMLElement>(selector)).flatMap((element) => {
				const r = element.getBoundingClientRect();
				if (r.height <= 0 || r.bottom <= view.top || r.top >= view.bottom) return [];
				return [{ element, top: r.top - view.top, bottom: r.bottom - view.top }];
			});
		const inspect = (selector: string) =>
			boxes(selector).map(({ top, bottom, element }) => {
				const style = getComputedStyle(element);
				return {
					top,
					bottom,
					marginTop: parseFloat(style.marginTop),
					marginBottom: parseFloat(style.marginBottom),
					paddingTop: parseFloat(style.paddingTop),
					paddingBottom: parseFloat(style.paddingBottom),
				};
			});
		const user = ".user-turn[data-message-id]";
		const answer = "[data-final-answer][data-message-id]";
		const identities = [user, answer].map((selector) => boxes(selector).map(({ element }) => element.dataset.messageId ?? ""));
		return {
			identities,
			geometry: {
				rows: inspect(isFlat ? "[data-timeline-row-id]" : "[data-solid-run-id], [data-virtual-run-id]"),
				user: inspect(user),
				assistantAuthor: inspect("[data-turn-author]"),
				summary: inspect(".execution-summary-toggle"),
				answer: inspect(answer),
				outcomeArticle: inspect("article.turn-row"),
			},
		};
	}, flat);
}
