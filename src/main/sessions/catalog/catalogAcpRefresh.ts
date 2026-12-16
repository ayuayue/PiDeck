import { isLocalProject } from "../../../shared/projectLocation";
import type { AcpAgentManager } from "../../acp/AcpAgentManager";
import type { AppLogger } from "../../logging/AppLogger";
import type { ProjectStore } from "../../projects/ProjectStore";
import type { SettingsStore } from "../../settings/SettingsStore";
import type { SessionCatalog } from "../SessionCatalog";

type AcpCatalogRefreshDeps = {
	projectStore: Pick<ProjectStore, "get">;
	settingsStore: Pick<SettingsStore, "get">;
	acpAgentManager: Pick<AcpAgentManager, "discoverSessions">;
	sessionCatalog: Pick<SessionCatalog, "mergeDiscoveredAcpSessions">;
	notifyCatalogRefreshed: (projectIds: Iterable<string>) => void;
	appLogger: Pick<AppLogger, "warn">;
};

/**
 * Startup prewarm and catalog refresh share one coalesced discovery path. Discovery spawns one
 * external CLI per enabled tool; an unchanged catalog therefore backs off instead of re-running
 * `npx` for every busy-session refresh forever.
 */
const BASE_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_MS = 10 * 60_000;

type RefreshState = {
	running: boolean;
	pending: boolean;
	timer?: ReturnType<typeof setTimeout>;
	lastFinishedAt: number;
	cooldownMs: number;
	signature: string;
};

export function createAcpCatalogRefresh(deps: AcpCatalogRefreshDeps): (projectId: string) => void {
	const states = new Map<string, RefreshState>();
	const discoveryProject = (projectId: string) => {
		const project = deps.projectStore.get(projectId);
		if (!project || !isLocalProject(project) || project.environment === "wsl") return undefined;
		const settings = deps.settingsStore.get();
		// 默认关闭外部发现展示时不再后台拉起外部 CLI 扫描，避免空耗子进程与撑大 catalog；
		// 需要接入外部 CLI 会话时走按需导入弹窗。
		if (settings.acpShowDiscoveredSessions !== true) return undefined;
		return settings.acpEnabled === true && settings.acpTools?.some((tool) => tool.enabled) ? project : undefined;
	};
	const signatureFor = (project: { path: string }) => {
		const settings = deps.settingsStore.get();
		const enabledTools = (settings.acpTools ?? []).filter((tool) => tool.enabled).map(({ id, command, args, protocol, env }) => ({ id, command, args, protocol, env }));
		return JSON.stringify({ path: project.path, acpEnabled: settings.acpEnabled === true, acpShowDiscoveredSessions: settings.acpShowDiscoveredSessions === true, enabledTools });
	};
	const schedule = (projectId: string): void => {
		const project = discoveryProject(projectId);
		if (!project) return;
		const signature = signatureFor(project);
		let state = states.get(projectId);
		if (!state) {
			state = { running: false, pending: false, lastFinishedAt: 0, cooldownMs: BASE_COOLDOWN_MS, signature };
			states.set(projectId, state);
		} else if (state.signature !== signature) {
			state.signature = signature;
			state.cooldownMs = BASE_COOLDOWN_MS;
			state.lastFinishedAt = 0;
			if (state.timer !== undefined) {
				clearTimeout(state.timer);
				state.timer = undefined;
			}
		}
		if (state.running) {
			state.pending = true;
			return;
		}
		if (state.timer !== undefined) return;
		const waitMs = Math.max(0, state.cooldownMs - (Date.now() - state.lastFinishedAt));
		const timer = setTimeout(() => {
			state.timer = undefined;
			state.running = true;
			void run(projectId, state);
		}, waitMs);
		(timer as { unref?: () => void }).unref?.();
		state.timer = timer;
	};
	const run = async (projectId: string, state: RefreshState): Promise<void> => {
		let changed = false;
		try {
			const project = discoveryProject(projectId);
			if (!project) return;
			const cwd = project.path;
			const isCurrent = () => discoveryProject(projectId)?.path === cwd;
			await deps.acpAgentManager.discoverSessions(cwd, async (sessions, namespaces) => {
				if (!isCurrent()) return;
				const merged = await deps.sessionCatalog.mergeDiscoveredAcpSessions(projectId, sessions, namespaces, isCurrent);
				if (merged && isCurrent()) {
					changed = true;
					deps.notifyCatalogRefreshed([projectId]);
				}
			});
		} catch (error) {
			void deps.appLogger.warn("session", "Background ACP catalog refresh failed", { projectId, error: error instanceof Error ? error.message : String(error) });
		} finally {
			state.running = false;
			state.lastFinishedAt = Date.now();
			state.cooldownMs = changed ? BASE_COOLDOWN_MS : Math.min(state.cooldownMs * 2, MAX_COOLDOWN_MS);
			if (state.pending) {
				state.pending = false;
				schedule(projectId);
			}
		}
	};
	return schedule;
}
