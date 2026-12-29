/**
 * 技能沉淀 IPC handler（薄层：主框架鉴权 + 入参校验 + 委托 SkillSedimentService）。
 *
 * 安全边界：
 * - 只接受 Electron 主框架（sender === window.webContents && senderFrame === mainFrame）；
 * - 渲染层禁传 systemPrompt、绝对目标路径或原始 cwd；
 * - 所有返回值统一包成 SkillSedimentResult<T>，避免泄露本机异常栈或敏感原文。
 */

import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { ipcChannels } from "../../shared/ipc";
import { isSkillSedimentHistory, SKILL_SEDIMENT_MAX_REFERENCES, SKILL_TARGET_KINDS, type SkillSedimentApproveInput, type SkillSedimentListFilter, type SkillSedimentProposalStatus, type SkillSedimentReferenceFile, type SkillSedimentResult, type SkillTargetKind } from "../../shared/types/skillSediment";
import type { SkillSedimentService } from "../skillSediment/SkillSedimentService";

const VALID_LIST_STATUSES = new Set<string>(["all", "active", "pending-brief", "materializing", "ready", "approved", "dismissed", "expired"]);
const MAX_ID_CHARS = 200;
const MAX_MARKDOWN_CHARS = 64 * 1024;
const MAX_REFERENCE_CHARS = 32 * 1024;
const HASH_RE = /^[a-f0-9]{64}$/;

export type SkillSedimentIpcDeps = {
	getWindow: () => BrowserWindow | null;
	service: SkillSedimentService;
	warn: (code: string, detail?: string) => void;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertNonEmptyId(value: unknown, code: string): string {
	if (typeof value !== "string") throw new Error(code);
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > MAX_ID_CHARS) throw new Error(code);
	return trimmed;
}

function parseListFilter(raw: unknown): SkillSedimentListFilter | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (!isPlainRecord(raw)) throw new Error("invalid-input");
	const filter: SkillSedimentListFilter = {};
	if (raw.status !== undefined) {
		if (typeof raw.status !== "string" || !VALID_LIST_STATUSES.has(raw.status)) throw new Error("invalid-input");
		filter.status = raw.status as SkillSedimentProposalStatus | "active" | "all";
	}
	if (raw.sessionId !== undefined) {
		filter.sessionId = assertNonEmptyId(raw.sessionId, "invalid-input");
	}
	return filter;
}

function parseApproveInput(raw: unknown): SkillSedimentApproveInput {
	if (!isPlainRecord(raw)) throw new Error("invalid-input");
	const proposalId = assertNonEmptyId(raw.proposalId, "invalid-input");
	const targetKind = typeof raw.targetKind === "string" && (SKILL_TARGET_KINDS as readonly string[]).includes(raw.targetKind) ? (raw.targetKind as SkillTargetKind) : null;
	if (!targetKind) throw new Error("target-forbidden");
	const name = assertNonEmptyId(raw.name, "invalid-skill-name");
	if (typeof raw.markdown !== "string" || !raw.markdown.trim() || raw.markdown.length > MAX_MARKDOWN_CHARS) {
		throw new Error("invalid-input");
	}
	if (typeof raw.approvalHash !== "string" || !HASH_RE.test(raw.approvalHash)) {
		throw new Error("approval-hash-mismatch");
	}
	const expectedBaseHash = raw.expectedBaseHash === undefined ? undefined : typeof raw.expectedBaseHash === "string" && HASH_RE.test(raw.expectedBaseHash) ? raw.expectedBaseHash : null;
	if (expectedBaseHash === null) throw new Error("invalid-input");
	const confirmUnmanagedOverwrite = raw.confirmUnmanagedOverwrite === true;
	let references: SkillSedimentReferenceFile[] | undefined;
	if (raw.references !== undefined) {
		if (!Array.isArray(raw.references) || raw.references.length > SKILL_SEDIMENT_MAX_REFERENCES) throw new Error("invalid-input");
		references = raw.references.map((item) => {
			if (!isPlainRecord(item) || typeof item.filename !== "string" || typeof item.content !== "string") throw new Error("invalid-input");
			if (!item.filename.trim() || item.filename.length > 100 || item.content.length > MAX_REFERENCE_CHARS) throw new Error("invalid-input");
			return { filename: item.filename.trim(), content: item.content };
		});
	}
	return {
		proposalId,
		targetKind,
		name,
		markdown: raw.markdown,
		approvalHash: raw.approvalHash,
		...(expectedBaseHash ? { expectedBaseHash } : {}),
		...(raw.previewId !== undefined ? { previewId: assertNonEmptyId(raw.previewId, "invalid-input") } : {}),
		...(confirmUnmanagedOverwrite ? { confirmUnmanagedOverwrite } : {}),
		...(references && references.length > 0 ? { references } : {}),
	};
}

export function registerSkillSedimentIpc(deps: SkillSedimentIpcDeps): () => void {
	const channels = [
		ipcChannels.skillSedimentStatus,
		ipcChannels.skillSedimentList,
		ipcChannels.skillSedimentTrigger,
		ipcChannels.skillSedimentMaterialize,
		ipcChannels.skillSedimentApprove,
		ipcChannels.skillSedimentDismiss,
		ipcChannels.skillSedimentDeleteProposal,
		ipcChannels.skillSedimentUnmuteAll,
		ipcChannels.skillSedimentCancel,
		ipcChannels.skillSedimentResetCooldown,
		ipcChannels.skillSedimentListManaged,
		ipcChannels.skillSedimentArchive,
		ipcChannels.skillSedimentRestore,
		ipcChannels.skillSedimentProposeFromMemory,
	];

	function assertAuthorized(event: IpcMainInvokeEvent): void {
		const window = deps.getWindow();
		if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
			throw new Error("sender-not-authorized");
		}
	}

	async function wrap<T>(event: IpcMainInvokeEvent, run: () => Promise<SkillSedimentResult<T>> | SkillSedimentResult<T>): Promise<SkillSedimentResult<T>> {
		try {
			assertAuthorized(event);
			return await run();
		} catch (error) {
			const code = error instanceof Error && /^[a-z0-9-]{1,80}$/.test(error.message) ? error.message : "operation-failed";
			deps.warn(code);
			return { ok: false, code };
		}
	}

	ipcMain.handle(ipcChannels.skillSedimentStatus, (event) => wrap(event, () => ({ ok: true, value: deps.service.status() })));
	ipcMain.handle(ipcChannels.skillSedimentList, (event, rawFilter?: unknown) =>
		wrap(event, () => ({
			ok: true,
			value: deps.service.list(parseListFilter(rawFilter)),
		})),
	);
	ipcMain.handle(ipcChannels.skillSedimentTrigger, (event, sessionId: unknown) => wrap(event, () => deps.service.triggerManual(assertNonEmptyId(sessionId, "invalid-input"))));
	ipcMain.handle(ipcChannels.skillSedimentMaterialize, (event, proposalId: unknown) => wrap(event, () => deps.service.materialize(assertNonEmptyId(proposalId, "invalid-input"))));
	ipcMain.handle(ipcChannels.skillSedimentApprove, (event, rawInput: unknown) => wrap(event, () => deps.service.approve(parseApproveInput(rawInput))));
	ipcMain.handle(ipcChannels.skillSedimentDismiss, (event, proposalId: unknown) => wrap(event, () => deps.service.dismiss(assertNonEmptyId(proposalId, "invalid-input"))));
	ipcMain.handle(ipcChannels.skillSedimentDeleteProposal, (event, proposalId: unknown, expectedStatus: unknown) =>
		wrap(event, () => {
			if (!isSkillSedimentHistory(expectedStatus)) throw new Error("invalid-input");
			return deps.service.deleteProposal(assertNonEmptyId(proposalId, "invalid-input"), expectedStatus);
		}),
	);
	ipcMain.handle(ipcChannels.skillSedimentUnmuteAll, (event) => wrap(event, () => ({ ok: true, value: deps.service.unmuteAll() })));
	ipcMain.handle(ipcChannels.skillSedimentCancel, (event) =>
		wrap(event, () => {
			deps.service.cancel();
			return { ok: true, value: null };
		}),
	);
	ipcMain.handle(ipcChannels.skillSedimentResetCooldown, (event, sessionId?: unknown) =>
		wrap(event, () => {
			const normalized = sessionId === undefined || sessionId === null || sessionId === "" ? undefined : assertNonEmptyId(sessionId, "invalid-input");
			return { ok: true, value: deps.service.resetCooldown(normalized) };
		}),
	);
	ipcMain.handle(ipcChannels.skillSedimentListManaged, (event) => wrap(event, () => ({ ok: true, value: deps.service.listManaged() })));
	ipcMain.handle(ipcChannels.skillSedimentArchive, (event, managedId: unknown) => wrap(event, () => deps.service.archiveManaged(assertNonEmptyId(managedId, "invalid-input"))));
	ipcMain.handle(ipcChannels.skillSedimentRestore, (event, managedId: unknown) => wrap(event, () => deps.service.restoreManaged(assertNonEmptyId(managedId, "invalid-input"))));
	ipcMain.handle(ipcChannels.skillSedimentProposeFromMemory, (event, rawInput?: unknown) =>
		wrap(event, () => {
			if (rawInput === undefined || rawInput === null) return deps.service.proposeFromMemory();
			if (!isPlainRecord(rawInput)) throw new Error("invalid-input");
			const projectId = rawInput.projectId === undefined || rawInput.projectId === null || rawInput.projectId === "" ? undefined : assertNonEmptyId(rawInput.projectId, "invalid-input");
			return deps.service.proposeFromMemory(projectId ? { projectId } : undefined);
		}),
	);

	return () => {
		for (const channel of channels) ipcMain.removeHandler(channel);
	};
}
