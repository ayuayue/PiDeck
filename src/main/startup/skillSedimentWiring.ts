/**
 * 技能沉淀主进程装配模块：把 SkillSedimentService 与 Electron/项目/技能目录/补全侧车/记忆/远端 SSH 接起来，
 * 避免往 main/index.ts 或 hostServicesStack.ts 堆业务逻辑。
 */

import { app, type BrowserWindow } from "electron";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { projectKeyFromPath } from "../../../resources/agent-memory/paths.mjs";
import { resolveAgentMemoryDir } from "../agentMemory/agentMemoryMounts";
import { resolveEnhanceTargetModel } from "../../shared/enhanceModelPreference";
import { ipcChannels } from "../../shared/ipc";
import { isLocalProject, isRemoteProject, type SshSessionLocator } from "../../shared/projectLocation";
import type { AgentTab, Project, SessionMessagePage, SessionRecord } from "../../shared/types";
import { REMOTE_RESOURCE_CODES } from "../../shared/types/remotePiManagement";
import type { SkillSedimentChangedEvent, SkillSedimentManagedEntry } from "../../shared/types/skillSediment";
import { readAgentMemoryEntries } from "../agentMemory/agentMemoryEntries";
import type { ConfigManager } from "../config/ConfigManager";
import { resolvePiAgentDirForHome } from "../config/localPiAgentDir";
import { createRemotePiResourceBackend } from "../config/RemotePiResourceBackend";
import { resolveDshHomeDir } from "../dsh/dshHostEnv";
import { registerSkillSedimentIpc } from "../ipc/skillSedimentIpc";
import type { AppLogger } from "../logging/AppLogger";
import type { EnhancePromptService } from "../pi/enhance/EnhancePromptService";
import type { ProjectStore } from "../projects/ProjectStore";
import type { RemoteHostConnectionService } from "../remote/RemoteHostConnectionService";
import type { SessionCatalog } from "../sessions/SessionCatalog";
import type { SettingsStore } from "../settings/SettingsStore";
import { dshSkillRoots, scanSkillRoots } from "../skills/skillCatalog";
import type { SkillManager } from "../skills/SkillManager";
import { buildTranscriptFromChatMessages, listRemoteExistingSkills, writeRemoteSedimentSkill, remoteRootForTargetKind } from "../skillSediment/remoteSkillSediment";
import { resolveLocalSessionTranscriptPath } from "../skillSediment/sessionTranscriptReader";
import { normalizePathKey } from "../skillSediment/sedimentHelpers";
import { matchesSkillFile } from "../skillSediment/skillIdentity";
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
	remoteFeatureEnabled?: boolean;
	remoteHostServiceIfEnabled?: () => Promise<RemoteHostConnectionService> | undefined;
	runPinnedRemoteCommand?: (input: { hostId: string; remoteCommand: string; timeoutMs?: number }) => Promise<{ exitCode: number; stdout: string; stderr?: string }>;
	getReadRemoteSessionHistoryPage?: () => ((input: { hostId: string; locator: SshSessionLocator; before?: number; beforeEntryId?: string }) => Promise<SessionMessagePage>) | undefined;
};

export type SkillSedimentWiringHandle = {
	service: SkillSedimentService;
	handleAgentSettled: (tab: AgentTab) => Promise<void>;
	unregisterIpc: () => void;
};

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
			if (st && st.isFile() && !st.isSymbolicLink()) out.push({ path: skillFile, mtimeMs: st.mtimeMs, size: st.size });
		} else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
			const st = await lstat(full).catch(() => null);
			if (st && st.isFile() && !st.isSymbolicLink()) out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
		}
	}
}

export function wireSkillSediment(deps: SkillSedimentWiringDeps): SkillSedimentWiringHandle {
	const { getMainWindow, settingsStore, sessionCatalog, projectStore, skillManager, configManager, completionService, appLogger } = deps;

	const remoteBackend =
		deps.remoteFeatureEnabled && deps.remoteHostServiceIfEnabled && deps.runPinnedRemoteCommand
			? createRemotePiResourceBackend({
					request: async (hostId, method, params) => {
						const svc = await deps.remoteHostServiceIfEnabled?.();
						if (!svc) throw new Error(REMOTE_RESOURCE_CODES.unavailable);
						return svc.request(hostId, method, params, { timeoutMs: 30000 });
					},
					requestProject: async (hostId, root, method, params) => {
						const svc = await deps.remoteHostServiceIfEnabled?.();
						if (!svc) throw new Error(REMOTE_RESOURCE_CODES.unavailable);
						const outcome = await svc.withProjectSession(hostId, root, (session) => session.request(method, params));
						if (!outcome.ok) throw new Error(outcome.code);
						return outcome.value;
					},
					resolveProject: async (projectId) => {
						const project = projectStore.get(projectId);
						if (!project || !isRemoteProject(project)) return { code: REMOTE_RESOURCE_CODES.invalid };
						return { hostId: project.locator.hostId, root: project.locator.remotePath };
					},
					resolveFacts: async (hostId) => {
						const svc = await deps.remoteHostServiceIfEnabled?.();
						if (!svc) throw new Error(REMOTE_RESOURCE_CODES.unavailable);
						const facts = await svc.remotePiRuntimeFacts(hostId);
						const home = await svc.remoteHome(hostId);
						if (!home) throw new Error(REMOTE_RESOURCE_CODES.unavailable);
						return { ...facts, home };
					},
					run: deps.runPinnedRemoteCommand,
				})
			: null;

	const emitChanged = (event: SkillSedimentChangedEvent) => {
		const window = getMainWindow();
		if (window && !window.isDestroyed()) window.webContents.send(ipcChannels.skillSedimentChanged, event);
	};

	const complete = (sessionId: string, input: { systemPrompt: string; text: string }): Promise<string> => {
		if (!completionService) return Promise.reject(new Error("service-unavailable"));
		const settings = settingsStore.get();
		const configured = settings.skillSediment?.model ?? settings.enhanceModel ?? null;
		const recordModel = sessionId === "memory" ? undefined : sessionCatalog.get(sessionId)?.model;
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
				return (await configManager.getProjectTrustDecision(toWslLinuxPath(toWindowsHostPath(project.path, wslEnv), wslEnv))) === true;
			}
			return (await configManager.getProjectTrustDecision(project.path)) === true;
		},
		listExistingSkills: async (projectId, registry: readonly SkillSedimentManagedEntry[]) => {
			const managedPaths = new Map(registry.filter((entry) => !entry.hostId && !entry.archivedAt && (entry.scope === "global" || entry.projectId === projectId)).map((entry) => [normalizePathKey(entry.path), entry]));
			const insert = (item: { name: string; description: string; path: string }) => {
				const owner = managedPaths.get(normalizePathKey(item.path));
				byName.set(item.name.toLowerCase(), { name: item.name, description: item.description, path: item.path, managed: !!owner && matchesSkillFile(owner, item.path) });
			};
			const project = projectId ? projectStore.get(projectId) : undefined;
			const projectRoot = project && isLocalProject(project) && project.kind !== "chat" ? project.path : undefined;
			const home = app.getPath("home");
			const dshHome = resolveDshHomeDir(settingsStore.get().dshHomeDir ?? "", app.getPath("userData"));
			const piGlobal = await skillManager.list();
			const roots = dshSkillRoots({ projectRoot, dshHome, agentsHome: join(home, ".agents") });
			if (projectRoot) roots.push({ path: join(projectRoot, ".pi", "skills"), rank: 0, source: "project-pi" });
			const localSkills = await scanSkillRoots(roots);
			const byName = new Map<string, ExistingSkillSummary & { path: string }>();
			for (const item of piGlobal.skills) {
				if (item.sourceId === "pideck-global") continue;
				insert(item);
			}
			for (const item of localSkills) {
				if (item.source.startsWith("project-") || !byName.has(item.name.toLowerCase())) insert(item);
			}
			return [...byName.values()];
		},
		snapshotSkillRoots: async (projectId) => {
			const entries: SkillSnapshotEntry[] = [];
			for (const dir of skillRootsForProject(projectId)) await snapshotDirectory(dir, entries);
			return computeSkillRootsSnapshotHash(entries);
		},
		readMemoryEntries: () =>
			readAgentMemoryEntries({
				root: resolveAgentMemoryDir(app.getPath("userData")),
				projects: () => projectStore.list().map((project) => ({ name: project.name, path: "locator" in project ? project.locator.remotePath : project.path })),
			}),
		resolveMemoryProjectKey: (project) => {
			const p = "locator" in project ? project.locator.remotePath : project.path;
			return projectKeyFromPath(p);
		},
		...(remoteBackend
			? {
					readRemoteTranscript: async (record, project, anchor) => {
						const reader = deps.getReadRemoteSessionHistoryPage?.();
						if (!reader || !isRemoteProject(project) || !record.locator || record.locator.kind !== "ssh") return null;
						const page = await reader({ hostId: project.locator.hostId, locator: record.locator });
						return buildTranscriptFromChatMessages(page.messages, anchor);
					},
					readRemoteSkill: async (hostId, projectId, kind, name) => {
						const { scope, root } = remoteRootForTargetKind(kind);
						const result = await remoteBackend.execute(hostId, { action: "list", scope, ...(scope === "project" ? { projectId } : {}) });
						if (!("files" in result)) throw new Error("remote-unavailable");
						return result.files.find((file) => file.root === root && file.path === name + "/SKILL.md")?.content ?? null;
					},
					listRemoteSkills: async (hostId, projectId, registry) => listRemoteExistingSkills({ backend: remoteBackend, hostId, projectId, registry }),
					writeRemoteSkill: async (req) => writeRemoteSedimentSkill({ backend: remoteBackend, ...req }),
				}
			: {}),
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
		await service.handleAgentSettled({ sessionId, backend: tab.backend ?? "pi", projectId: tab.projectId });
	};

	return { service, handleAgentSettled, unregisterIpc };
}
