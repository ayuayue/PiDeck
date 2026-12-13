import { isLocalProject } from "../../../shared/projectLocation";
import type { AcpAgentManager } from "../../acp/AcpAgentManager";
import type { AppLogger } from "../../logging/AppLogger";
import type { ProjectStore } from "../../projects/ProjectStore";
import type { SettingsStore } from "../../settings/SettingsStore";
import { BackgroundScanCoordinator } from "../BackgroundScanCoordinator";
import type { SessionCatalog } from "../SessionCatalog";

type AcpCatalogRefreshDeps = {
	projectStore: Pick<ProjectStore, "get">;
	settingsStore: Pick<SettingsStore, "get">;
	acpAgentManager: Pick<AcpAgentManager, "discoverSessions">;
	sessionCatalog: Pick<SessionCatalog, "mergeDiscoveredAcpSessions">;
	notifyCatalogRefreshed: (projectIds: Iterable<string>) => void;
	appLogger: Pick<AppLogger, "warn">;
};

/** Startup prewarm and catalog refresh share one coalesced discovery path. */
export function createAcpCatalogRefresh(deps: AcpCatalogRefreshDeps): (projectId: string) => void {
	const coordinator = new BackgroundScanCoordinator(60_000);
	const discoveryProject = (projectId: string) => {
		const project = deps.projectStore.get(projectId);
		if (!project || !isLocalProject(project) || project.environment === "wsl") return undefined;
		const settings = deps.settingsStore.get();
		return settings.acpEnabled === true && settings.acpTools?.some((tool) => tool.enabled) ? project : undefined;
	};
	return (projectId) => {
		if (!discoveryProject(projectId)) return;
		coordinator.schedule(projectId, async () => {
			const project = discoveryProject(projectId);
			if (!project) return;
			const cwd = project.path;
			const isCurrent = () => discoveryProject(projectId)?.path === cwd;
			try {
				await deps.acpAgentManager.discoverSessions(cwd, async (sessions, namespaces) => {
					if (!isCurrent()) return;
					const changed = await deps.sessionCatalog.mergeDiscoveredAcpSessions(projectId, sessions, namespaces, isCurrent);
					if (changed && isCurrent()) deps.notifyCatalogRefreshed([projectId]);
				});
			} catch (error) {
				void deps.appLogger.warn("session", "Background ACP catalog refresh failed", { projectId, error: error instanceof Error ? error.message : String(error) });
			}
		});
	};
}
