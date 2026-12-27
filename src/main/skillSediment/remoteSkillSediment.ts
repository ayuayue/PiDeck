/**
 * 远端 SSH 项目的技能沉淀适配模块：
 * 只复用既有冻结 resources.* 域与 RemoteSessionHistoryReader 投影结果，零 SSH helper 脚本改动。
 * 远端暂不支持 references/ 多文件包（返回 remote-references-unsupported）与自动归档。
 */

import type { ChatMessage } from "../../shared/types";
import { REMOTE_RESOURCE_CODES, type RemoteResourceFile, type RemoteResourceResult } from "../../shared/types/remotePiManagement";
import { SKILL_TARGET_KINDS, type SkillSedimentManagedEntry, type SkillSedimentProposalAction, type SkillSedimentReferenceFile, type SkillTargetKind } from "../../shared/types/skillSediment";
import { parseSkillFrontmatter } from "../skills/skillCatalog";
import { validateRenderedSkillMarkdown, type ExistingSkillSummary } from "./sedimentPrompts";
import { computeApprovalHash, computeSha256, type TranscriptMessage } from "./sedimentRules";
import { SEDIMENT_MAX_MESSAGES, type SessionTranscriptSnapshot } from "./sessionTranscriptReader";

export type RemotePiResourceBackendPort = {
	execute: (hostId: string, input: unknown) => Promise<RemoteResourceResult>;
};

export type RemoteExistingSkill = ExistingSkillSummary & { path: string; content: string; version: string };

const MAX_MESSAGE_CHARS = 8000;

function extractChatMessageTextAndTools(message: ChatMessage): { text: string; tools: string[] } {
	const rec = message as unknown as Record<string, unknown>;
	const parts: string[] = [];
	const tools: string[] = [];
	// 空字符串表示剔除思考内容后没有可见正文，不能回退到包含思考的原文。
	if (typeof message.textWithoutThinking === "string") {
		parts.push(message.textWithoutThinking.trim());
	} else if (typeof message.text === "string" && message.text.trim()) {
		parts.push(message.text.trim());
	} else if (typeof rec.content === "string" && rec.content.trim()) {
		parts.push(rec.content.trim());
	} else if (Array.isArray(rec.content)) {
		for (const block of rec.content) {
			if (!block || typeof block !== "object") continue;
			const b = block as Record<string, unknown>;
			if (b.type === "text" && typeof b.text === "string" && b.text.trim()) parts.push(b.text.trim());
			else if ((b.type === "toolCall" || b.type === "tool_use") && typeof b.name === "string" && b.name.trim()) tools.push(b.name.trim());
		}
	}
	const metaToolCalls = rec.toolCalls ?? message.meta?.toolCalls;
	if (Array.isArray(metaToolCalls)) {
		for (const call of metaToolCalls) {
			if (call && typeof call === "object") {
				const name = (call as Record<string, unknown>).name;
				if (typeof name === "string" && name.trim()) tools.push(name.trim());
			}
		}
	}
	if (typeof message.meta?.toolName === "string" && message.meta.toolName.trim()) {
		tools.push(message.meta.toolName.trim());
	}
	const joined = parts.join("\n").trim();
	return { text: joined.length > MAX_MESSAGE_CHARS ? `${joined.slice(0, MAX_MESSAGE_CHARS)}…` : joined, tools };
}

/** 将 RemoteSessionHistoryReader 返回的 ChatMessage 数组转换为统一的会话转录快照。 */
export function buildTranscriptFromChatMessages(messages: readonly ChatMessage[], anchor?: string): SessionTranscriptSnapshot {
	const extracted: TranscriptMessage[] = [];
	const distinct = new Set<string>();
	let totalToolCalls = 0;
	let lastRole: "user" | "assistant" | undefined;
	let lastAssistantStopReason: string | undefined;

	for (const message of messages) {
		if (message.role !== "user" && message.role !== "assistant") {
			const metaTool = typeof message.meta?.toolName === "string" ? message.meta.toolName.trim() : "";
			if (metaTool) {
				lastRole = undefined;
				totalToolCalls += 1;
				distinct.add(metaTool);
			}
			continue;
		}
		const { text, tools } = extractChatMessageTextAndTools(message);
		lastRole = text ? message.role : undefined;
		if (!text && tools.length === 0) continue;
		if (message.role === "assistant" && typeof message.stopReason === "string") {
			lastAssistantStopReason = message.stopReason;
		}
		totalToolCalls += tools.length;
		for (const tool of tools) distinct.add(tool);
		extracted.push({ messageId: message.id, role: message.role, content: text, ...(tools.length > 0 ? { toolCalls: tools } : {}) });
	}
	const end = anchor ? extracted.findIndex((message) => message.messageId === anchor) + 1 : extracted.length;
	const bounded = extracted.slice(Math.max(0, end - SEDIMENT_MAX_MESSAGES), end);
	return { messages: bounded, totalToolCalls, distinctToolNames: distinct.size, lastRole, lastAssistantStopReason };
}

export function remoteRootForTargetKind(targetKind: SkillTargetKind): { scope: "project" | "global"; root: "agents-skills" | "skills" } {
	if (targetKind === "project-agents") return { scope: "project", root: "agents-skills" };
	if (targetKind === "project-pi") return { scope: "project", root: "skills" };
	if (targetKind === "global-agents") return { scope: "global", root: "agents-skills" };
	return { scope: "global", root: "skills" };
}

export function remoteSkillCanonicalPath(hostId: string, targetKind: SkillTargetKind, name: string): string {
	const { scope, root } = remoteRootForTargetKind(targetKind);
	return `ssh://${hostId}/${scope}/${root}/${name}/SKILL.md`;
}

function extractRemoteFiles(value: RemoteResourceResult): RemoteResourceFile[] | null {
	if (typeof value !== "object" || value === null || !("files" in value)) return null;
	const files = (value as { files?: unknown }).files;
	return Array.isArray(files) ? (files as RemoteResourceFile[]) : null;
}

function isRemoteFileResult(value: RemoteResourceResult): value is RemoteResourceFile {
	return typeof value === "object" && value !== null && "content" in value && "version" in value && "path" in value && "root" in value;
}

/** 旧版项目记录缺 projectId 时按非受管处理。全局技能才允许同主机多项目共享。 */
export function matchesRemoteSkill(entry: SkillSedimentManagedEntry, hostId: string, projectId: string, scope: "project" | "global", path: string): boolean {
	return !entry.archivedAt && entry.hostId === hostId && entry.scope === scope && (scope === "global" || entry.projectId === projectId) && entry.path === path;
}

/** 经冻结的 resources.list 拉取远端项目 + 全局技能列表，单侧失败时保留成功侧。 */
export async function listRemoteExistingSkills(input: { backend: RemotePiResourceBackendPort; hostId: string; projectId: string; registry: readonly SkillSedimentManagedEntry[] }): Promise<RemoteExistingSkill[]> {
	const byName = new Map<string, RemoteExistingSkill>();
	const scopes: Array<{ scope: "project" | "global"; params: Record<string, unknown> }> = [
		{ scope: "project", params: { action: "list", scope: "project", projectId: input.projectId } },
		{ scope: "global", params: { action: "list", scope: "global" } },
	];
	let succeeded = 0;
	for (const item of scopes) {
		try {
			const res = await input.backend.execute(input.hostId, item.params);
			const files = extractRemoteFiles(res);
			if (!files) continue;
			succeeded += 1;
			for (const file of files) {
				if (file.root !== "agents-skills" && file.root !== "skills") continue;
				if (!file.path.endsWith("/SKILL.md")) continue;
				const parsed = parseSkillFrontmatter(file.content);
				const name = (parsed.name ?? file.path.slice(0, -"/SKILL.md".length)).trim();
				if (!name) continue;
				const canonical = `ssh://${input.hostId}/${item.scope}/${file.root}/${file.path}`;
				const key = name.toLowerCase();
				if (!byName.has(key)) {
					byName.set(key, {
						name,
						description: parsed.description ?? "",
						path: canonical,
						content: file.content,
						version: file.version,
						managed: input.registry.some((entry) => matchesRemoteSkill(entry, input.hostId, input.projectId, item.scope, canonical) && entry.name === name && entry.contentHash === computeSha256(file.content)),
					});
				}
			}
		} catch {
			// 单侧失败允许继续使用另一侧。
		}
	}
	if (succeeded === 0) throw new Error("remote-unavailable");
	return [...byName.values()];
}

function mapRemoteError(action: SkillSedimentProposalAction, error: unknown): string {
	const code = error instanceof Error ? error.message : String(error);
	if (code === REMOTE_RESOURCE_CODES.conflict) return action === "create" ? "skill-already-exists" : "base-content-changed";
	if (code === REMOTE_RESOURCE_CODES.unconfirmed) return "post-write-verify-failed";
	if (code === REMOTE_RESOURCE_CODES.unavailable || code === REMOTE_RESOURCE_CODES.unsupported) return "remote-unavailable";
	return "write-failed";
}

/** 经冻结的 resources.create / resources.write 原子落盘远端 SKILL.md（不支持 references/）。 */
export async function writeRemoteSedimentSkill(req: {
	backend: RemotePiResourceBackendPort;
	hostId: string;
	projectId: string;
	action: SkillSedimentProposalAction;
	targetKind: SkillTargetKind;
	name: string;
	markdown: string;
	approvalHash: string;
	expectedBaseHash?: string;
	confirmUnmanagedOverwrite?: boolean;
	references?: readonly SkillSedimentReferenceFile[];
	registry: readonly SkillSedimentManagedEntry[];
}): Promise<{ ok: true; path: string; scope: "project" | "global"; contentHash: string } | { ok: false; code: string; detail?: string }> {
	if (computeApprovalHash(req.markdown, req.references) !== req.approvalHash) {
		return { ok: false, code: "approval-hash-mismatch" };
	}
	if (req.references && req.references.length > 0) {
		return { ok: false, code: "remote-references-unsupported" };
	}
	const validation = validateRenderedSkillMarkdown(req.name, req.markdown);
	if (!validation.ok) return { ok: false, code: validation.code, ...(validation.detail ? { detail: validation.detail } : {}) };
	if (!(SKILL_TARGET_KINDS as readonly string[]).includes(req.targetKind)) return { ok: false, code: "target-forbidden" };

	const { scope, root } = remoteRootForTargetKind(req.targetKind);
	const canonicalPath = remoteSkillCanonicalPath(req.hostId, req.targetKind, req.name);
	const normalized = req.markdown.replace(/\r\n/g, "\n");
	const ref = { root, path: `${req.name}/SKILL.md` };

	if (req.action === "create") {
		try {
			const res = await req.backend.execute(req.hostId, {
				action: "create",
				scope,
				...(scope === "project" ? { projectId: req.projectId } : {}),
				ref,
				content: normalized,
			});
			if (!isRemoteFileResult(res) || res.path !== ref.path || res.root !== ref.root || res.content !== normalized) return { ok: false, code: "post-write-verify-failed" };
			return { ok: true, path: canonicalPath, scope, contentHash: computeSha256(normalized) };
		} catch (error) {
			return { ok: false, code: mapRemoteError("create", error) };
		}
	}

	const managed = req.registry.find((entry) => matchesRemoteSkill(entry, req.hostId, req.projectId, scope, canonicalPath) && entry.name === req.name && entry.targetKind === req.targetKind);
	if (!managed && !req.confirmUnmanagedOverwrite) return { ok: false, code: "unmanaged-skill-protected" };

	let remoteVersion: string;
	try {
		const current = await req.backend.execute(req.hostId, {
			action: "read",
			scope,
			...(scope === "project" ? { projectId: req.projectId } : {}),
			ref,
		});
		if (!isRemoteFileResult(current)) return { ok: false, code: "target-skill-not-found" };
		if (!req.expectedBaseHash || computeSha256(current.content) !== req.expectedBaseHash) {
			return { ok: false, code: "base-content-changed" };
		}
		if (managed?.contentHash !== req.expectedBaseHash && !req.confirmUnmanagedOverwrite) return { ok: false, code: "unmanaged-skill-protected" };
		remoteVersion = current.version;
	} catch (error) {
		const code = error instanceof Error ? error.message : "";
		return { ok: false, code: code === REMOTE_RESOURCE_CODES.unavailable ? "remote-unavailable" : "target-skill-not-found" };
	}

	try {
		const res = await req.backend.execute(req.hostId, {
			action: "write",
			scope,
			...(scope === "project" ? { projectId: req.projectId } : {}),
			ref,
			content: normalized,
			expectedVersion: remoteVersion,
		});
		if (!isRemoteFileResult(res) || res.path !== ref.path || res.root !== ref.root || res.content !== normalized) return { ok: false, code: "post-write-verify-failed" };
		return { ok: true, path: canonicalPath, scope, contentHash: computeSha256(normalized) };
	} catch (error) {
		return { ok: false, code: mapRemoteError("update", error) };
	}
}
