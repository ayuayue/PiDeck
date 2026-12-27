/** 同一次提炼必须使用同一组有效消息。只持久化摘要，后续追加对话不改变既有提案的取材范围。 */
import { isLocalProject } from "../../shared/projectLocation";
import type { Project } from "../../shared/types";
import type { SkillSedimentProposal } from "../../shared/types/skillSediment";
import type { SkillSedimentServiceDeps } from "./SkillSedimentService";
import { collectMemoryClusterDigest } from "./memoryCluster";
import { computeSha256, buildSedimentTranscript } from "./sedimentRules";
import { readSessionTranscript, type SessionTranscriptSnapshot } from "./sessionTranscriptReader";
import { scanSkillContent } from "./contentScan";
import { normalizePathKey } from "./sedimentHelpers";

export function projectVersion(project: Project | undefined): string | undefined {
	if (!project) return undefined;
	const path = isLocalProject(project) ? normalizePathKey(project.path) : [project.locator.hostId, project.locator.remotePath];
	return computeSha256(JSON.stringify([project.id, project.kind, path]));
}

export type AnalysisSource = { sessionId: string; backend: "pi" | "dsh" | "acp" | "memory"; project?: Project; remoteHostId?: string; title?: string; transcript: string; version: string; messageCount: number; lastMessageId?: string; snapshot?: SessionTranscriptSnapshot };

/** 匿名、已移除、位置不一致的会话一律在任何读取之前拒绝。 */
export class SedimentSources {
	constructor(private readonly deps: SkillSedimentServiceDeps) {}
	project(id?: string) {
		if (!id) return undefined;
		const project = this.deps.getProject(id);
		if (!project || project.missing || project.id !== id) throw new Error("project-missing");
		return project;
	}
	memory(projectId?: string): AnalysisSource {
		if (!this.deps.readMemoryEntries) throw new Error("unsupported");
		const project = this.project(projectId);
		if (project && !isLocalProject(project)) throw new Error("remote-unsupported");
		const filterKey = project ? this.deps.resolveMemoryProjectKey?.(project) : undefined;
		if (projectId !== undefined && !filterKey?.trim()) throw new Error("project-missing");
		const list = this.deps.readMemoryEntries();
		if (!list) throw new Error("memory-insufficient");
		const { digest, entryCount } = collectMemoryClusterDigest(list, filterKey);
		if (entryCount < 2) throw new Error("memory-insufficient");
		return { sessionId: projectId ? "memory:" + projectId : "memory:global", project, backend: "memory", transcript: digest, messageCount: entryCount, version: computeSha256(JSON.stringify([projectVersion(project), digest])) };
	}
	async session(sessionId: string, limit?: number, anchor?: string): Promise<AnalysisSource & { snapshot: SessionTranscriptSnapshot }> {
		const record = this.deps.getSessionRecord(sessionId);
		if (!record) throw new Error("session-not-found");
		if (record.noSession) throw new Error("session-unreadable");
		const project = this.project(record.projectId);
		let snapshot: SessionTranscriptSnapshot | null;
		let backend: "pi" | "acp" | "dsh";
		let identity: string;
		const remoteHostId = project && !isLocalProject(project) ? project.locator.hostId : undefined;
		if (remoteHostId || record.locator?.kind === "ssh") {
			if ((record.backend ?? "pi") !== "pi") throw new Error("remote-unsupported");
			if (!project || !remoteHostId || record.locator?.kind !== "ssh" || record.locator.hostId !== remoteHostId || !this.deps.readRemoteTranscript) throw new Error("remote-unavailable");
			backend = "pi";
			identity = JSON.stringify(record.locator);
			const location = projectVersion(project);
			snapshot = await this.deps.readRemoteTranscript(record, project, anchor);
			const current = this.deps.getSessionRecord(sessionId);
			if (!current || current.noSession || (current.backend ?? "pi") !== "pi" || current.projectId !== record.projectId || JSON.stringify(current.locator) !== identity || projectVersion(this.project(current.projectId)) !== location) throw new Error("source-changed");
		} else {
			const resolved = this.deps.resolveSessionFile(record, project);
			if (!resolved) throw new Error("session-unreadable");
			backend = resolved.backend;
			identity = resolved.filePath;
			snapshot = readSessionTranscript(backend, resolved.filePath, anchor);
		}
		if (!snapshot?.messages.length) throw new Error(limit === undefined ? "empty-transcript" : "source-changed");
		const messages = limit === undefined ? snapshot.messages : snapshot.messages.slice(0, limit);
		const version = computeSha256(JSON.stringify([sessionId, backend, identity, projectVersion(project), messages]));
		return { sessionId, backend, project, title: record.title && !scanSkillContent(record.title) ? record.title : undefined, remoteHostId, snapshot, version, transcript: buildSedimentTranscript(messages), messageCount: messages.length, lastMessageId: messages.at(-1)?.messageId };
	}
	async recheck(source: AnalysisSource) {
		const current = source.backend === "memory" ? this.memory(source.project?.id) : await this.session(source.sessionId, source.messageCount, source.lastMessageId);
		if (current.version !== source.version) throw new Error("source-changed");
	}
	async fromBrief(proposal: SkillSedimentProposal) {
		const stamp = proposal.discovery;
		if (!stamp) throw new Error("source-changed");
		const source = await this.session(proposal.sessionId, stamp.messageCount, stamp.lastMessageId);
		if (source.version !== stamp.version || source.backend !== proposal.backend || source.project?.id !== proposal.projectId || source.remoteHostId !== proposal.remoteHostId) throw new Error("source-changed");
		return source;
	}
}
