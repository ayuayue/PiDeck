/**
 * 技能沉淀主进程装配模块：把 SkillSedimentService 与 Electron/项目/技能目录/补全侧车接起来，
 * 避免往 main/index.ts 或 hostServicesStack.ts 堆业务逻辑。
 */

import { app, type BrowserWindow } from "electron";
import { lstat, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { resolveEnhanceTargetModel } from "../../shared/enhanceModelPreference";
import { ipcChannels } from "../../shared/ipc";
import { isLocalProject } from "../../shared/projectLocation";
import type { AgentTab, Project, SessionRecord } from "../../shared/types";
import type { SkillSedimentChangedEvent, SkillSedimentManagedEntry } from "../../shared/types/skillSediment";
import type { ConfigManager } from "../config/ConfigManager";
import { resolvePiAgentDirForHome } from "../config/localPiAgentDir";
import { resolveDshHomeDir } from "../dsh/dshHostEnv";
import { registerSkillSedimentIpc } from "../ipc/skillSedimentIpc";
import type { AppLogger } from "../logging/AppLogger";
import type { EnhancePromptService } from "../pi/enhance/EnhancePromptService";
import type { ProjectStore } from "../projects/ProjectStore";
import type { SessionCatalog } from "../sessions/SessionCatalog";
import type { SettingsStore } from "../settings/SettingsStore";
import { dshSkillRoots, scanSkillRoots } from "../skills/skillCatalog";
import type { SkillManager } from "../skills/SkillManager";
import { resolveLocalSessionTranscriptPath } from "../skillSediment/sessionTranscriptReader";
import { computeSkillRootsSnapshotHash, type SkillSnapshotEntry } from "../skillSediment/sedimentRules";
import { SkillSedimentService } from "../skillSediment/SkillSedimentService";
import type { ExistingSkillSummary } from "../skillSediment/sedimentPrompts";
import { toWindowsHostPath, toWslLinuxPath } from "../wsl/WslPaths";

export type SkillSedimentWiringDeps = {
	getMainWindow: () => BrowserWindow | null;
	settingsStore: SettingsStore;
	sessionCatalog: SessionCatalog;
	projectStore: ProjectStore;
	skillManager: SkillManager;
	configManager: ConfigManager;
	completionService: EnhancePromptService | null;
	appLogger: AppLogger;
	getSessionRuntimeState?: (sessionId: string) => { backend?: string; isStreaming?: boolean; isCompacting?: boolean } | undefined;
	resolveWslPath?: (filePath: string, record: SessionRecord, project: Project | undefined) => string | undefined;
};

export type SkillSedimentWiringHandle = {
	service: SkillSedimentService;
	handleAgentSettled: (tab: AgentTab) => Promise<void>;
	unregisterIpc: () => void;
};

function normalizePathKey(p: string): string {
	const r = resolve(p);
	return process.platform === "win32" ? r.toLowerCase() : r;
}

async function snapshotDirectory(dir: string, out: SkillSnapshotEntry[]): Promise<void> {
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			const skillFile = join(full, "SKILL.md");
			const st = await lstat(skillFile).catch(() => null);
			if (st && st.isFile() && !st.isSymbolicLink()) {
				out.push({ path: skillFile, mtimeMs: st.mtimeMs, size: st.size });
			}
		} else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
			const st = await lstat(full).catch(() => null);
			if (st && st.isFile() && !st.isSymbolicLink()) {
				out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
			}
		}
	}
}

export function wireSkillSediment(deps: SkillSedimentWiringDeps): SkillSedimentWiringHandle {
	const { getMainWindow, settingsStore, sessionCatalog, projectStore, skillManager, configManager, completionService, appLogger } = deps;

	const emitChanged = (event: SkillSedimentChangedEvent) => {
		const window = getMainWindow();
		if (window && !window.isDestroyed()) {
			window.webContents.send(ipcChannels.skillSedimentChanged, event);
		}
	};

	const complete = (sessionId: string, input: { systemPrompt: string; text: string }): Promise<string> => {
		if (!completionService) return Promise.reject(new Error("service-unavailable"));
		const settings = settingsStore.get();
		const configured = settings.skillSediment?.model ?? settings.enhanceModel ?? null;
		const recordModel = sessionCatalog.get(sessionId)?.model;
		const target = resolveEnhanceTargetModel({
			configured,
			recordModel: recordModel ? { provider: recordModel.provider, modelId: recordModel.modelId } : undefined,
		});
		if (!target) return Promise.reject(new Error("no-model"));

		return new Promise<string>((resolvePromise, rejectPromise) => {
			void completionService
				.enhance(
					{ provider: target.provider, modelId: target.modelId, userText: input.text, systemPrompt: input.systemPrompt },
					{
						onDelta: () => undefined,
						onDone: (text) => resolvePromise(text),
						onAborted: () => rejectPromise(new Error("aborted")),
						onError: (errorKind, message) => rejectPromise(new Error(`${errorKind || "model-error"}:${message}`)),
					},
				)
				.then((accepted) => {
					if (!accepted.ok) rejectPromise(new Error(accepted.errorKind || "service-unavailable"));
				})
				.catch((error: unknown) => rejectPromise(error));
		});
	};

	const skillRootsForProject = (projectId: string | undefined): string[] => {
		const home = app.getPath("home");
		const agentDir = resolvePiAgentDirForHome(home);
		const roots = [join(home, ".agents", "skills"), join(agentDir, "skills")];
		const project = projectId ? projectStore.get(projectId) : undefined;
		if (project && isLocalProject(project) && project.kind !== "chat") {
			roots.push(join(project.path, ".agents", "skills"), join(project.path, ".pi", "skills"));
		}
		return roots;
	};

	const service = new SkillSedimentService({
		root: join(app.getPath("userData"), "skill-sediment"),
		getSettings: () => settingsStore.get(),
		getSessionRecord: (sessionId) => sessionCatalog.getRecord(sessionId),
		getProject: (projectId) => projectStore.get(projectId),
		resolveSessionFile: (record, project) =>
			resolveLocalSessionTranscriptPath({
				record,
				project,
				userDataDir: app.getPath("userData"),
				dshHomeDir: resolveDshHomeDir(settingsStore.get().dshHomeDir ?? "", app.getPath("userData")),
				wslResolve: deps.resolveWslPath,
			}),
		resolveTargetRoots: (project) => {
			const home = app.getPath("home");
			return {
				globalHome: home,
				globalAgentDir: resolvePiAgentDirForHome(home),
				...(project && isLocalProject(project) && project.kind !== "chat" ? { projectRoot: project.path } : {}),
			};
		},
		isProjectTrusted: async (project) => {
			if (!isLocalProject(project)) return false;
			if (project.environment === "wsl" && project.wslDistro) {
				const wslEnv = { distro: project.wslDistro, user: project.wslUser ?? "", windowsHome: app.getPath("home"), linuxHome: "" };
				const hostPath = toWindowsHostPath(project.path, wslEnv);
				const linuxPath = toWslLinuxPath(hostPath, wslEnv);
				return (await configManager.getProjectTrustDecision(linuxPath)) === true;
			}
			return (await configManager.getProjectTrustDecision(project.path)) === true;
		},
		listExistingSkills: async (projectId, registry: readonly SkillSedimentManagedEntry[]) => {
			const managedPaths = new Set(registry.map((entry) => normalizePathKey(entry.path)));
			const project = projectId ? projectStore.get(projectId) : undefined;
			const projectRoot = project && isLocalProject(project) && project.kind !== "chat" ? project.path : undefined;
			const home = app.getPath("home");
			const dshHome = resolveDshHomeDir(settingsStore.get().dshHomeDir ?? "", app.getPath("userData"));
			const piGlobal = await skillManager.list();
			const dshList = await scanSkillRoots(dshSkillRoots({ projectRoot, dshHome, agentsHome: join(home, ".agents") }));

			const byName = new Map<string, ExistingSkillSummary & { path: string }>();
			for (const item of piGlobal.skills) {
				if (item.sourceId === "pideck-global") continue;
				byName.set(item.name.toLowerCase(), {
					name: item.name,
					description: item.description,
					path: item.path,
					managed: managedPaths.has(normalizePathKey(item.path)),
				});
			}
			for (const item of dshList) {
				if (!byName.has(item.name.toLowerCase())) {
					byName.set(item.name.toLowerCase(), {
						name: item.name,
						description: item.description,
						path: item.path,
						managed: managedPaths.has(normalizePathKey(item.path)),
					});
				}
			}
			return [...byName.values()];
		},
		snapshotSkillRoots: async (projectId) => {
			const entries: SkillSnapshotEntry[] = [];
			for (const dir of skillRootsForProject(projectId)) {
				await snapshotDirectory(dir, entries);
			}
			return computeSkillRootsSnapshotHash(entries);
		},
		complete,
		cancelCompletion: () => completionService?.cancel(),
		invalidateSkillCache: () => skillManager.invalidateListCache(),
		canReloadPiSession: (sessionId) => {
			const record = sessionCatalog.get(sessionId);
			if (!record || (record.backend ?? "pi") !== "pi") return false;
			const project = record.projectId ? projectStore.get(record.projectId) : undefined;
			if (!project || !isLocalProject(project)) return false;
			const runtime = deps.getSessionRuntimeState?.(sessionId);
			return Boolean(runtime && runtime.backend === "pi" && !runtime.isStreaming && !runtime.isCompacting);
		},
		emitChanged,
		logger: {
			info: (message, meta) => void appLogger.info("skill-sediment", message, meta),
			warn: (message, meta) => void appLogger.warn("skill-sediment", message, meta),
		},
	});

	const unregisterIpc = registerSkillSedimentIpc({
		getWindow: getMainWindow,
		service,
		warn: (code, detail) => void appLogger.warn("skill-sediment", `ipc rejected: ${code}`, detail ? { detail } : undefined),
	});

	const handleAgentSettled = async (tab: AgentTab) => {
		const sessionId = tab.deckSessionId;
		if (!sessionId) return;
		await service.handleAgentSettled({
			sessionId,
			backend: tab.backend ?? "pi",
			projectId: tab.projectId,
		});
	};

	return { service, handleAgentSettled, unregisterIpc };
}
