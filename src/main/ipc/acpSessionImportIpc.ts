/**
 * 原生 ACP 外部 CLI 会话的按需扫描与显式接入 IPC：
 * - `acp:sessions-scan`：按项目按需只读扫描已启用/检测到的外部 CLI 历史，标注是否已接入及是否有 Pi 副本；
 * - `acp:sessions-import`：仅把用户勾选的条目以 `acpProvenance: "imported"` 登记进 catalog（零拷贝，支持原生 session/load 续聊），并清除对应删除墓碑。
 */
import { ipcMain } from "electron";
import { ipcChannels } from "../../shared/ipc";
import { isLocalProject } from "../../shared/projectLocation";
import type { AcpExternalSessionSummary, AcpExternalSessionsScanResult, AcpImportSessionInput, AcpImportSessionsResult } from "../../shared/types/acp";
import type { AcpAgentManager } from "../acp/AcpAgentManager";
import { isAcpCwdInsideProject } from "../acp/AcpSessionDiscovery";
import { acpSessionNamespaces } from "../acp/acpSessionNamespace";
import type { AppLogger } from "../logging/AppLogger";
import type { ProjectStore } from "../projects/ProjectStore";
import type { SessionCatalog } from "../sessions/SessionCatalog";
import { acpSessionIdentityKey } from "../sessions/catalog/catalogAcpDiscovery";
import { catalogDisplayTitle } from "../sessions/catalog/catalogTitleOwnership";
import type { SettingsStore } from "../settings/SettingsStore";
import { resolveProjectWslIdentity } from "../wsl/WslProjectEnvironment";

const MAX_IMPORT_BATCH = 500;

export type AcpSessionImportIpcDeps = {
	projectStore: Pick<ProjectStore, "get">;
	settingsStore: Pick<SettingsStore, "get">;
	sessionCatalog: Pick<SessionCatalog, "listEntries" | "importAcpSessions">;
	acpAgentManager: Pick<AcpAgentManager, "scanProjectSessions" | "localTools">;
	notifyCatalogRefreshed: (projectIds: Iterable<string>) => void;
	appLogger: Pick<AppLogger, "info" | "warn">;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseOptionalString(value: unknown, maxLength: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed && trimmed.length <= maxLength ? trimmed : undefined;
}

function parseOptionalTimestamp(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 8.64e15 ? value : undefined;
}

function parseImportItems(raw: unknown, projectPath: string): AcpImportSessionInput[] {
	if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_IMPORT_BATCH) {
		throw new Error("acp: invalid session import payload");
	}
	const out: AcpImportSessionInput[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const namespace = parseOptionalString(item.namespace, 256);
		const toolId = parseOptionalString(item.toolId, 256);
		const sessionId = parseOptionalString(item.sessionId, 1024);
		const cwd = parseOptionalString(item.cwd, 32_768);
		if (!namespace || !toolId || !sessionId || !cwd) continue;
		if (!isAcpCwdInsideProject(projectPath, cwd)) continue;
		out.push({
			namespace,
			toolId,
			sessionId,
			cwd,
			title: parseOptionalString(item.title, 500),
			createdAt: parseOptionalTimestamp(item.createdAt),
			updatedAt: parseOptionalTimestamp(item.updatedAt),
		});
	}
	return out;
}

export function registerAcpSessionImportIpc(deps: AcpSessionImportIpcDeps): void {
	const { projectStore, settingsStore, sessionCatalog, acpAgentManager, notifyCatalogRefreshed, appLogger } = deps;

	const resolveEligibleProject = (rawProjectId: unknown) => {
		const projectId = parseOptionalString(rawProjectId, 256);
		if (!projectId) throw new Error("acp: invalid projectId");
		const project = projectStore.get(projectId);
		if (!project) throw new Error(`Project not found: ${projectId}`);
		const settings = settingsStore.get();
		if (!isLocalProject(project) || resolveProjectWslIdentity(project, settings) !== undefined) {
			throw new Error("UNSUPPORTED_PROJECT_LOCATION");
		}
		if (settings.acpEnabled !== true) throw new Error("ACP backend is disabled");
		return { project, settings };
	};

	ipcMain.handle(ipcChannels.acpSessionsScan, async (_event, rawProjectId: unknown, rawOptions?: unknown): Promise<AcpExternalSessionsScanResult> => {
		const { project, settings } = resolveEligibleProject(rawProjectId);
		const toolId = isRecord(rawOptions) ? parseOptionalString(rawOptions.toolId, 256) : undefined;
		const scanned = await acpAgentManager.scanProjectSessions(project.path, { toolId });
		const availableTools = acpAgentManager.localTools.available();
		const toolNames = new Map(availableTools.map((tool) => [tool.id, tool.name]));
		const namespaces = acpSessionNamespaces(availableTools.length > 0 ? availableTools : (settings.acpTools ?? []));

		// 汇总当前项目已有记录：已认领的原生 ACP（非 discovered）标成 imported；已有 Pi 转译副本单独标注提示。
		const entries = sessionCatalog.listEntries().filter((entry) => entry.projectId === project.id && !entry.supersededBy);
		const importedNativeByKey = new Map<string, string>();
		const piCopies = new Set<string>();
		for (const entry of entries) {
			if (entry.environment !== "native" || entry.locator?.kind === "ssh") continue;
			if (entry.backend === "acp" && entry.acpSessionId && entry.acpProvenance !== "discovered") {
				const ns = entry.acpOrigin?.namespace ?? namespaces.get(entry.acpToolId ?? entry.agentPreset ?? "");
				if (ns) importedNativeByKey.set(acpSessionIdentityKey(ns, entry.acpSessionId), entry.id);
			} else if ((!entry.backend || entry.backend === "pi") && entry.filePath && entry.acpImportedSessionId && (entry.source === "codex" || entry.source === "claude" || entry.source === "codebuddy")) {
				piCopies.add(acpSessionIdentityKey(entry.source, entry.acpImportedSessionId));
			}
		}

		const sessions: AcpExternalSessionSummary[] = scanned.sessions.map((session) => {
			const key = acpSessionIdentityKey(session.namespace, session.sessionId);
			const existingSessionId = importedNativeByKey.get(key);
			const displayTitle = catalogDisplayTitle(session.title) || session.sessionId.slice(0, 12);
			return {
				namespace: session.namespace,
				toolId: session.toolId,
				toolName: toolNames.get(session.toolId) ?? session.toolId,
				sessionId: session.sessionId,
				cwd: session.cwd,
				title: displayTitle,
				createdAt: session.createdAt,
				updatedAt: session.updatedAt,
				status: existingSessionId ? "imported" : "available",
				...(existingSessionId ? { existingSessionId } : {}),
				...(piCopies.has(key) ? { hasPiImportCopy: true } : {}),
			};
		});

		return {
			sessions,
			tools: scanned.tools.map(({ id, name, command, args, protocol }) => ({ id, name, command, args, protocol })),
			errors: scanned.errors,
		};
	});

	ipcMain.handle(ipcChannels.acpSessionsImport, async (_event, rawProjectId: unknown, rawSessions: unknown): Promise<AcpImportSessionsResult> => {
		const { project, settings } = resolveEligibleProject(rawProjectId);
		const items = parseImportItems(rawSessions, project.path);
		if (items.length === 0) return { imported: 0, skipped: 0, sessionIds: [] };
		const availableTools = acpAgentManager.localTools.available();
		const namespaces = acpSessionNamespaces(availableTools.length > 0 ? availableTools : (settings.acpTools ?? []));
		const result = await sessionCatalog.importAcpSessions(project.id, items, namespaces);
		if (result.imported > 0) {
			notifyCatalogRefreshed([project.id]);
		}
		void appLogger.info("session", "Native ACP sessions imported", {
			projectId: project.id,
			requested: items.length,
			imported: result.imported,
			skipped: result.skipped,
		});
		return result;
	});
}
