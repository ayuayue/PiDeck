/**
 * 定时任务与自动化 IPC 通道子表：由 src/shared/ipc.ts 展开组装，
 * 并登记在 scripts/check-ipc-wiring.mjs 的 CHANNEL_MODULES 中。
 */
export const automationIpc = {
	automationGetSnapshot: "automation:get-snapshot",
	automationCreateTask: "automation:create-task",
	automationUpdateTask: "automation:update-task",
	automationDeleteTask: "automation:delete-task",
	automationRunNow: "automation:run-now",
	automationAbortRun: "automation:abort-run",
	automationDeleteRuns: "automation:delete-runs",
	automationClearRuns: "automation:clear-runs",
	automationUpdateSettings: "automation:update-settings",
	automationPreviewCron: "automation:preview-cron",
	automationMarkRunsRead: "automation:mark-runs-read",
	automationGenerateDraft: "automation:generate-draft",
	automationRewritePrompt: "automation:rewrite-prompt",
	automationChanged: "automation:changed",
} as const;
