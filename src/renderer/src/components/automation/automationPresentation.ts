import type { AutomationDraftProposal, AutomationRun, AutomationSchedule } from "../../../../shared/types";
import { getI18nLocale, t, type TranslationKey } from "../../i18n";
import { parseCronVisualState } from "./cronScheduleModel";

const WEEKDAY_SHORT_KEYS: readonly TranslationKey[] = ["automation.cronWeekday.0", "automation.cronWeekday.1", "automation.cronWeekday.2", "automation.cronWeekday.3", "automation.cronWeekday.4", "automation.cronWeekday.5", "automation.cronWeekday.6"];

function pad2(value: number): string {
	return String(value).padStart(2, "0");
}

/** 把调度配置翻成人话短语（如「工作日 09:00」）；复杂自定义表达式回退显示原始 Cron。 */
export function formatScheduleHuman(schedule: AutomationSchedule): string {
	if (schedule.type === "manual") return t("automation.manualTrigger");
	const state = parseCronVisualState(schedule.expression);
	switch (state.kind) {
		case "every-minutes":
			return t("automation.humanCron.everyMinutes", { interval: String(state.interval) });
		case "hourly":
			return t("automation.humanCron.hourly", { minute: pad2(state.minute) });
		case "daily":
			return t("automation.humanCron.daily", { time: `${pad2(state.hour)}:${pad2(state.minute)}` });
		case "weekdays":
			return t("automation.humanCron.weekdays", { time: `${pad2(state.hour)}:${pad2(state.minute)}` });
		case "weekly": {
			const days = state.days.map((d) => t(WEEKDAY_SHORT_KEYS[d] ?? "automation.cronWeekday.1")).join("/");
			return t("automation.humanCron.weekly", { days, time: `${pad2(state.hour)}:${pad2(state.minute)}` });
		}
		case "monthly":
			return t("automation.humanCron.monthly", { day: String(state.day), time: `${pad2(state.hour)}:${pad2(state.minute)}` });
		case "custom":
			return schedule.expression;
	}
}

export function formatShortRunTime(timestamp?: number): string {
	if (!timestamp) return "-";
	const locale = getI18nLocale();
	return new Date(timestamp).toLocaleString(locale === "pseudo" ? "en-US" : locale, {
		month: "numeric",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

export function formatRunTrigger(trigger: AutomationRun["trigger"]): string {
	if (trigger === "schedule") return t("automation.trigger.schedule");
	if (trigger === "catch-up") return t("automation.trigger.catchUp");
	return t("automation.trigger.manual");
}

export function formatRunDuration(ms?: number): string {
	if (!ms || ms <= 0) return "-";
	const seconds = Math.floor(ms / 1000);
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	const remainingSec = seconds % 60;
	return `${minutes}m ${remainingSec}s`;
}

export function runBadgeMeta(run: Pick<AutomationRun, "status" | "outcome">): {
	label: string;
	variant: "success" | "danger" | "warning" | "info" | "neutral";
	pulse?: boolean;
} {
	switch (run.status) {
		case "queued":
			return { label: t("automation.status.queued"), variant: "info", pulse: true };
		case "starting":
			return { label: t("automation.status.starting"), variant: "info", pulse: true };
		case "running":
			return { label: t("automation.status.running"), variant: "info", pulse: true };
		case "succeeded":
			if (run.outcome === "clean") return { label: t("automation.outcome.clean"), variant: "success" };
			if (run.outcome === "finding") return { label: t("automation.outcome.finding"), variant: "warning" };
			return { label: t("automation.status.succeeded"), variant: "success" };
		case "aborted":
			return { label: t("automation.status.aborted"), variant: "warning" };
		case "skipped":
			return { label: t("automation.status.skipped"), variant: "neutral" };
		case "timed-out":
			return { label: t("automation.status.timedOut"), variant: "danger" };
		case "interrupted":
			return { label: t("automation.status.interrupted"), variant: "danger" };
		case "budget-exhausted":
		case "failed":
			return { label: t("automation.status.failed"), variant: "danger" };
	}
}

export type AutomationStarterTemplate = {
	id: string;
	nameKey: TranslationKey;
	descKey: TranslationKey;
	promptKey: TranslationKey;
	schedule: AutomationSchedule;
	quietWhenClean: boolean;
};

export const AUTOMATION_STARTER_TEMPLATES: readonly AutomationStarterTemplate[] = [
	{
		id: "pr-audit",
		nameKey: "automation.template.prAudit.name",
		descKey: "automation.template.prAudit.desc",
		promptKey: "automation.template.prAudit.prompt",
		schedule: { type: "cron", expression: "0 9 * * 1-5" },
		quietWhenClean: true,
	},
	{
		id: "daily-digest",
		nameKey: "automation.template.dailyDigest.name",
		descKey: "automation.template.dailyDigest.desc",
		promptKey: "automation.template.dailyDigest.prompt",
		schedule: { type: "cron", expression: "30 18 * * *" },
		quietWhenClean: false,
	},
	{
		id: "dep-audit",
		nameKey: "automation.template.depAudit.name",
		descKey: "automation.template.depAudit.desc",
		promptKey: "automation.template.depAudit.prompt",
		schedule: { type: "cron", expression: "0 10 * * 1" },
		quietWhenClean: true,
	},
	{
		id: "docs-drift",
		nameKey: "automation.template.docsDrift.name",
		descKey: "automation.template.docsDrift.desc",
		promptKey: "automation.template.docsDrift.prompt",
		schedule: { type: "cron", expression: "0 17 * * 5" },
		quietWhenClean: true,
	},
];

export function buildDraftFromTemplate(template: AutomationStarterTemplate, projectId: string): AutomationDraftProposal {
	return {
		name: t(template.nameKey),
		projectId,
		prompt: t(template.promptKey),
		schedule: template.schedule,
		quietWhenClean: template.quietWhenClean,
		nextRuns: [],
		timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "local",
	};
}
