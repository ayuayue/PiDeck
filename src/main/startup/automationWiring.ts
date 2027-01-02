import { app, type BrowserWindow } from "electron";
import type { MainProcessLocale, MainProcessTranslationKey } from "../../shared/i18n/mainProcessCopy";
import type { AutomationSnapshot, ChatMessage } from "../../shared/types";
import type { AgentProfileStore } from "../agents/AgentProfileStore";
import { AutomationAgentServer } from "../automation/AutomationAgentServer";
import { AutomationAgentService } from "../automation/AutomationAgentService";
import { AutomationDraftService } from "../automation/AutomationDraftService";
import { AutomationRunCoordinator } from "../automation/AutomationRunCoordinator";
import { extractAutomationRunOutcome } from "../automation/automationRunSummary";
import { AutomationScheduler } from "../automation/AutomationScheduler";
import type { AutomationStore } from "../automation/AutomationStore";
import type { ConfigManager } from "../config/ConfigManager";
import type { GitService } from "../git/GitService";
import type { AppLogger } from "../logging/AppLogger";
import { isMainWindowFocused } from "../notifications/alertFocusGate";
import { notifyAutomationRunFinished } from "../notifications/automationToast";
import { resolveNotificationLogoUri } from "../notifications/notificationToast";
import type { AgentManager } from "../pi/AgentManager";
import type { EnhancePromptService } from "../pi/enhance/EnhancePromptService";
import type { ProjectStore } from "../projects/ProjectStore";
import type { SessionCatalog } from "../sessions/SessionCatalog";
import type { SessionRuntimeCoordinator } from "../sessions/SessionRuntimeCoordinator";
import type { SettingsStore } from "../settings/SettingsStore";
import type { QuitCleanupRegistry } from "../lifecycle/QuitCleanupRegistry";

/**
 * 定时任务主进程启动装配（从 src/main/index.ts 外移，保持巨文件只降不涨）：
 * 1. AutomationRunCoordinator（含智能体角色注入 + 运行结果摘要/静默判定）
 * 2. AutomationScheduler（本地 Cron 调度与 7 天补跑）
 * 3. AutomationAgentService + AutomationAgentServer（例外十一：让本机 pi 会话里的 AI 直接创建/管理自动任务）
 * 4. AutomationDraftService（例外四：自动任务页面内「AI 一句话生成草稿 / 改写独立指令」）
 */
export function setupAutomationRuntime(deps: {
	automationStore: AutomationStore;
	automationSnapshot: AutomationSnapshot | null | undefined;
	automationDraftCompletionService: EnhancePromptService | null;
	agentProfileStore: AgentProfileStore | null;
	agentManager: AgentManager;
	compositeAgentGateway: { getMessages: (agentId: string) => ChatMessage[] };
	sessionCatalog: SessionCatalog;
	sessionRuntimeCoordinator: SessionRuntimeCoordinator;
	projectStore: ProjectStore;
	settingsStore: SettingsStore;
	configManager: ConfigManager;
	gitService: GitService;
	appLogger: AppLogger;
	quitCleanup: QuitCleanupRegistry;
	getLocale: () => MainProcessLocale;
	mainCopy: (key: MainProcessTranslationKey, params?: Record<string, string | number>) => string;
	getMainWindow: () => BrowserWindow | null;
	activateNotification: (sessionId?: string) => void;
	notifyCatalogRefreshed: (projectIds: string[]) => void;
}): {
	automationRunCoordinator: AutomationRunCoordinator;
	automationScheduler: AutomationScheduler;
	automationDraftService: AutomationDraftService | null;
	automationAgentReady: Promise<void>;
} {
	const {
		automationStore,
		automationSnapshot,
		automationDraftCompletionService,
		agentProfileStore,
		agentManager,
		compositeAgentGateway,
		sessionCatalog,
		sessionRuntimeCoordinator,
		projectStore,
		settingsStore,
		configManager,
		gitService,
		appLogger,
		quitCleanup,
		getLocale,
		mainCopy,
		getMainWindow,
		activateNotification,
		notifyCatalogRefreshed,
	} = deps;

	const automationRunCoordinator = new AutomationRunCoordinator({
		store: automationStore,
		getLocale,
		catalog: sessionCatalog,
		sessionRuntimeCoordinator,
		projectStore,
		gitService,
		logger: appLogger,
		resolveAgentPrompt: (agentId) => agentProfileStore?.get(agentId)?.systemPrompt,
		readRunOutcome: (target) => extractAutomationRunOutcome(compositeAgentGateway.getMessages(target.agentId)),
		notifyRunFinished: (run) => {
			const settings = settingsStore.get();
			notifyAutomationRunFinished({
				run,
				taskName: run.taskName,
				enabled: settings.enableNotifications,
				alertOnlyWhenUnfocused: settings.alertOnlyWhenUnfocused,
				windowFocused: isMainWindowFocused(getMainWindow()),
				logoUri: resolveNotificationLogoUri({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
				bodyFor: (success) => (success ? mainCopy("mainNotification.automationDone", { name: run.taskName }) : mainCopy("mainNotification.automationFailed", { name: run.taskName, error: run.error || run.status })),
				actionLabel: mainCopy("mainNotification.open"),
				onClick: () => activateNotification(run.sessionId),
				logger: appLogger,
			});
		},
		notifySessionCatalogChanged: (projectId) => notifyCatalogRefreshed([projectId]),
	});

	const automationScheduler = new AutomationScheduler(automationStore);
	automationScheduler.setTriggerHandler(async (task, scheduledFor, trigger) => {
		await automationRunCoordinator.enqueueRun(task, scheduledFor, trigger);
	});
	if (automationSnapshot) automationScheduler.start();

	// 例外十一：本机 pi 会话内自动任务回环端点，只绑定调用方当前会话所属项目（后台自动任务会话双保险禁止调用）
	const isAutomationCaller = (agentId: string): boolean => {
		const binding = sessionRuntimeCoordinator.getRuntimeBinding(agentId);
		return binding ? automationRunCoordinator.isAutomationSession(binding.sessionId) : false;
	};
	const agentService = new AutomationAgentService({
		store: automationStore,
		scheduler: automationScheduler,
		coordinator: automationRunCoordinator,
		isCallerAutomationSession: isAutomationCaller,
		resolveCallerProjectId: (agentId) => {
			const binding = sessionRuntimeCoordinator.getRuntimeBinding(agentId);
			if (!binding || automationRunCoordinator.isAutomationSession(binding.sessionId)) return undefined;
			return sessionCatalog.get(binding.sessionId)?.projectId;
		},
		hasAgentProfile: (agentId) => Boolean(agentProfileStore?.get(agentId)),
		log: (level, message, detail) => void appLogger[level]("automation", message, detail),
	});
	const agentServer = new AutomationAgentServer((agentId, request) => agentService.handle(agentId, request));
	agentManager.setAutomationHost({
		registerAgent: (agentId) => agentServer.registerAgent(agentId),
		unregisterAgent: (agentId) => agentServer.unregisterAgent(agentId),
	});
	const automationAgentReady = agentServer.start().then(
		() => undefined,
		() => undefined,
	);

	// 例外四：页面内 AI 一句话生成草稿与 Prompt 改写服务
	const automationDraftService = automationDraftCompletionService
		? new AutomationDraftService({
				completionService: automationDraftCompletionService,
				listProjects: () => projectStore.list().map((p) => ({ id: p.id, name: p.name })),
				listAgents: () => (agentProfileStore?.list() ?? []).map((a) => ({ id: a.id, name: a.name, description: a.description })),
				resolveFallbackModel: async () => {
					const configured = settingsStore.get().enhanceModel;
					if (configured?.provider && configured.modelId) return configured;
					try {
						const piSettings = await configManager.getSettingsConfig();
						const provider = typeof piSettings.parsed?.defaultProvider === "string" ? piSettings.parsed.defaultProvider.trim() : "";
						const modelId = typeof piSettings.parsed?.defaultModel === "string" ? piSettings.parsed.defaultModel.trim() : "";
						if (provider && modelId) return { provider, modelId };
					} catch {
						// 忽略配置读取失败，继续尝试最近会话模型
					}
					const recent = sessionCatalog
						.listEntries()
						.filter((row) => (!row.backend || row.backend === "pi") && row.model?.provider && row.model?.modelId)
						.sort((a, b) => b.updatedAt - a.updatedAt)[0];
					if (recent?.model?.provider && recent.model.modelId) {
						return { provider: recent.model.provider, modelId: recent.model.modelId };
					}
					return null;
				},
			})
		: null;

	quitCleanup.register("automation", () => {
		agentServer.stop();
		const checkpoint = automationScheduler.stop();
		automationRunCoordinator.dispose();
		return checkpoint;
	});

	return { automationRunCoordinator, automationScheduler, automationDraftService, automationAgentReady };
}
