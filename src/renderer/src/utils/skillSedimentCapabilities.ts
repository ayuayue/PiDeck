/**
 * 技能沉淀前端能力判定与纯工具（零 React 依赖）。
 *
 * 与 docs/skill-sedimentation-plan.md §3 能力矩阵一一对应：
 * 不支持的组合在 UI 层直接隐藏入口，不渲染点不了的假按钮。
 */

import type { SessionRecord } from "../../../shared/types";
import type { SkillSedimentProposal, SkillSedimentReferenceFile, SkillTargetKind } from "../../../shared/types/skillSediment";

export type SkillSedimentProjectLike = { missing?: boolean; kind?: "chat" | "project"; locator?: { kind?: string } };

/** 判断某个会话是否支持技能沉淀（手动触发 / 自动发现）：含本地 pi/dsh/acp 与远端 SSH pi。 */
export function supportsSkillSediment(session: Pick<SessionRecord, "backend" | "noSession" | "locator"> | null | undefined, project?: SkillSedimentProjectLike | null): boolean {
	if (!session) return false;
	if (session.noSession === true) return false;
	const backend = session.backend ?? "pi";
	const isRemote = session.locator?.kind === "ssh" || project?.locator?.kind === "ssh";
	if (isRemote) return backend === "pi";
	return backend === "pi" || backend === "dsh" || backend === "acp";
}

/** 返回当前上下文可选的目标写入目录白名单（永不含 pideck-global）。 */
export function availableSkillTargetKinds(project?: SkillSedimentProjectLike | null, proposal?: Pick<SkillSedimentProposal, "scope" | "suggestedTargetKind">): SkillTargetKind[] {
	const canProject = Boolean(project && !project.missing && project.kind !== "chat");
	if (!canProject && (proposal?.scope === "project" || proposal?.suggestedTargetKind.startsWith("project-"))) return [];
	return canProject ? ["project-agents", "project-pi", "global-agents", "global-pi"] : ["global-agents", "global-pi"];
}

/** 仅同步正文开头仍与上一次名称完全一致的模板标题，保留用户自定义标题与后文。 */
export function syncSkillDraftName(markdown: string, previousName: string, nextName: string): string {
	const normalized = markdown.replace(/\r\n/g, "\n");
	const header = /^---\n[\s\S]*?\n---(?=\n|$)/.exec(normalized)?.[0];
	if (!header) return normalized;
	const body = normalized.slice(header.length).replace(/^(\n+)# ([^\n]*)/, (line, spacing, title) => (title === previousName ? `${spacing}# ${nextName}` : line));
	return header.replace(/^name:.*$/m, () => `name: ${nextName}`) + body;
}

/** 前端 SHA-256（与主进程 computeSha256 同口径：先统一 CRLF 为 LF）。 */
export async function computeClientSha256Hex(text: string): Promise<string> {
	const normalized = text.replace(/\r\n/g, "\n");
	const bytes = new TextEncoder().encode(normalized);
	const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 前端审批哈希（与主进程 computeApprovalHash 逐字节一致：无附件时退化为 computeClientSha256Hex）。 */
export async function computeClientApprovalHash(markdown: string, references?: readonly SkillSedimentReferenceFile[]): Promise<string> {
	if (!references || references.length === 0) return computeClientSha256Hex(markdown);
	const normalizedMd = markdown.replace(/\r\n/g, "\n");
	const sorted = [...references].sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
	const parts = [normalizedMd, ...sorted.map((ref) => `\0REF:${ref.filename}\0${ref.content.replace(/\r\n/g, "\n")}`)];
	return computeClientSha256Hex(parts.join("\n"));
}

/** 稳定错误码 → i18n key 映射表。 */
const ERROR_COPY_KEYS: Readonly<Record<string, string>> = {
	"no-model": "skillSediment.error.noModel",
	"not-worthy": "skillSediment.error.notWorthy",
	busy: "skillSediment.error.busy",
	aborted: "skillSediment.error.aborted",
	"empty-transcript": "skillSediment.error.emptyTranscript",
	"session-not-found": "skillSediment.error.sessionUnavailable",
	"session-unreadable": "skillSediment.error.sessionUnavailable",
	"remote-unsupported": "skillSediment.error.remoteUnsupported",
	"project-untrusted": "skillSediment.error.projectUntrusted",
	"chat-project-unsupported": "skillSediment.error.chatProjectUnsupported",
	"project-missing": "skillSediment.error.projectMissing",
	"skill-already-exists": "skillSediment.error.alreadyExists",
	"target-skill-not-found": "skillSediment.error.targetNotFound",
	"unmanaged-skill-protected": "skillSediment.error.unmanagedProtected",
	"base-content-changed": "skillSediment.error.baseChanged",
	"source-changed": "skillSediment.error.sourceChanged",
	"managed-skill-changed": "skillSediment.error.managedSkillChanged",
	"reference-invalid": "skillSediment.error.referenceInvalid",
	"remote-registration-failed": "skillSediment.error.remoteRegistrationFailed",
	"write-recovery-required": "skillSediment.error.writeRecoveryRequired",
	"approval-hash-mismatch": "skillSediment.error.approvalMismatch",
	"target-forbidden": "skillSediment.error.targetForbidden",
	"path-outside-root": "skillSediment.error.pathOutsideRoot",
	"invalid-skill-name": "skillSediment.error.invalidName",
	"invalid-frontmatter": "skillSediment.error.invalidFrontmatter",
	"frontmatter-name-mismatch": "skillSediment.error.nameMismatch",
	"description-required": "skillSediment.error.descriptionRequired",
	"description-too-long": "skillSediment.error.descriptionTooLong",
	"body-empty": "skillSediment.error.bodyEmpty",
	"body-too-large": "skillSediment.error.bodyTooLarge",
	"body-too-long": "skillSediment.error.bodyTooLong",
	"content-empty": "skillSediment.error.bodyEmpty",
	"content-invisible-chars": "skillSediment.error.contentInvisible",
	"content-control-chars": "skillSediment.error.contentControl",
	"content-injection": "skillSediment.error.contentInjection",
	"content-secret": "skillSediment.error.contentSecret",
	"reference-too-many": "skillSediment.error.referenceTooMany",
	"invalid-reference-name": "skillSediment.error.invalidReferenceName",
	"duplicate-reference-name": "skillSediment.error.duplicateReferenceName",
	"reference-empty": "skillSediment.error.referenceEmpty",
	"reference-too-large": "skillSediment.error.referenceTooLarge",
	"reference-too-many-lines": "skillSediment.error.referenceTooManyLines",
	"already-archived": "skillSediment.error.alreadyArchived",
	"not-archived": "skillSediment.error.notArchived",
	"remote-archive-unsupported": "skillSediment.error.remoteArchiveUnsupported",
	"remote-references-unsupported": "skillSediment.error.remoteReferencesUnsupported",
	"remote-unavailable": "skillSediment.error.remoteUnavailable",
	"memory-insufficient": "skillSediment.error.memoryInsufficient",
	"post-write-verify-failed": "skillSediment.error.postWriteVerifyFailed",
	"invalid-model-output": "skillSediment.error.invalidModelOutput",
	"already-approved": "skillSediment.error.alreadyApproved",
	"proposal-not-found": "skillSediment.error.inactive",
	"proposal-not-active": "skillSediment.error.inactive",
	"sediment-store-write-failed": "skillSediment.error.storeFailed",
	"remote-registration-pending": "skillSediment.error.remotePending",
	unsupported: "skillSediment.error.unsupported",
};

export function resolveSkillSedimentErrorKey(code: string): string {
	return ERROR_COPY_KEYS[code] ?? "skillSediment.error.generic";
}

export function formatSkillSedimentError(code: string, translate: (key: string) => string, detail?: string): string {
	const base = translate(resolveSkillSedimentErrorKey(code));
	if (code === "not-worthy" && detail) return `${base} ${detail}`;
	return base;
}

/** 根据 SKILL.md 原文计算正文部分字节数与行数（不含 frontmatter，与主进程验证同口径）。 */
export function measureSkillBody(markdown: string): { bytes: number; lines: number } {
	const normalized = markdown.replace(/\r\n/g, "\n");
	const match = normalized.match(/^---\n[\s\S]*?\n---\n?([\s\S]*)$/);
	const body = (match ? match[1] : normalized).trim();
	if (!body) return { bytes: 0, lines: 0 };
	return { bytes: new TextEncoder().encode(body).byteLength, lines: body.split("\n").length };
}
