/**
 * 技能沉淀 Jotai 状态层：主进程 SedimentStore 为唯一真值，这里只做镜像与弹窗协调。
 */

import { atom, type Getter, type Setter } from "jotai";
import type { SkillSedimentApproveOutcome, SkillSedimentManagedEntry, SkillSedimentProposal, SkillSedimentResult, SkillSedimentStatus } from "../../../shared/types/skillSediment";
import { desktopApi } from "../desktopApi";

const DEFAULT_STATUS: SkillSedimentStatus = {
	running: false,
	runningKind: null,
	autoProposeEnabled: false,
	minToolCalls: 8,
	pendingCount: 0,
	consecutiveDismisses: 0,
	cooldownUntil: 0,
	mutedSessionCount: 0,
	lastRunAt: null,
	lastSkipReason: null,
};

export const skillSedimentStatusAtom = atom<SkillSedimentStatus>(DEFAULT_STATUS);
export const skillSedimentProposalsAtom = atom<SkillSedimentProposal[]>([]);
export const skillSedimentManagedAtom = atom<SkillSedimentManagedEntry[]>([]);

skillSedimentStatusAtom.onMount = (set) => {
	let disposed = false;
	const refresh = () => {
		void desktopApi.skillSediment
			.status()
			.then((res) => {
				if (!disposed && res.ok) set(res.value);
			})
			.catch(() => undefined);
	};
	refresh();
	const off = desktopApi.skillSediment.onChanged(refresh);
	return () => {
		disposed = true;
		off();
	};
};

skillSedimentProposalsAtom.onMount = (set) => {
	let disposed = false;
	const refresh = () => {
		void desktopApi.skillSediment
			.list({ status: "all" })
			.then((res) => {
				if (!disposed && res.ok) set(res.value);
			})
			.catch(() => undefined);
	};
	refresh();
	const off = desktopApi.skillSediment.onChanged(refresh);
	return () => {
		disposed = true;
		off();
	};
};

skillSedimentManagedAtom.onMount = (set) => {
	let disposed = false;
	const refresh = () => {
		void desktopApi.skillSediment
			.listManaged()
			.then((res) => {
				if (!disposed && res.ok) set(res.value);
			})
			.catch(() => undefined);
	};
	refresh();
	const off = desktopApi.skillSediment.onChanged(refresh);
	return () => {
		disposed = true;
		off();
	};
};

/** 活跃待审提案数量。 */
export const skillSedimentPendingCountAtom = atom((get) => get(skillSedimentProposalsAtom).filter((item) => item.status === "pending-brief" || item.status === "materializing" || item.status === "ready").length);

export type SkillSedimentPreviewDialogState = {
	open: boolean;
	mode: "loading" | "ready" | "error";
	sessionId?: string;
	proposal?: SkillSedimentProposal;
	errorCode?: string;
	errorDetail?: string;
	savedOutcome?: SkillSedimentApproveOutcome;
};

export const skillSedimentPreviewDialogAtom = atom<SkillSedimentPreviewDialogState | null>(null);

/** 用 loading 对象本身标识一次请求。关闭、取消或切换预览之后，旧响应没有权力再打开弹窗。 */
async function requestPreview(get: Getter, set: Setter, sessionId: string, run: () => Promise<SkillSedimentResult<SkillSedimentProposal>>, proposal?: SkillSedimentProposal) {
	const loading: SkillSedimentPreviewDialogState = { open: true, mode: "loading", sessionId, proposal };
	set(skillSedimentPreviewDialogAtom, loading);
	try {
		const result = await run();
		if (get(skillSedimentPreviewDialogAtom) !== loading) return;
		if (result.ok) set(skillSedimentPreviewDialogAtom, { open: true, mode: "ready", sessionId: result.value.sessionId, proposal: result.value });
		else set(skillSedimentPreviewDialogAtom, { ...loading, mode: "error", errorCode: result.code, errorDetail: result.detail });
	} catch {
		if (get(skillSedimentPreviewDialogAtom) === loading) set(skillSedimentPreviewDialogAtom, { ...loading, mode: "error", errorCode: "operation-failed" });
	}
}

export const triggerSkillSedimentForSessionAtom = atom(null, (get, set, sessionId: string) => requestPreview(get, set, sessionId, () => desktopApi.skillSediment.trigger(sessionId)));

/** 已有更新稿必须经主进程重新绑定当前磁盘版本，正文沿用待审草稿。 */
export const openSkillSedimentProposalPreviewAtom = atom(null, async (get, set, proposal: SkillSedimentProposal) => {
	if (proposal.action === "create" && proposal.status === "ready" && proposal.draft) {
		set(skillSedimentPreviewDialogAtom, { open: true, mode: "ready", sessionId: proposal.sessionId, proposal });
		return;
	}
	await requestPreview(get, set, proposal.sessionId, () => desktopApi.skillSediment.materialize(proposal.id), proposal);
});

/** 冲突刷新始终留在同一份更新表单。仅同一目标的新预览可以替换审批基线。 */
export const refreshSkillSedimentPreviewAtom = atom(null, async (get, set): Promise<SkillSedimentResult<SkillSedimentProposal> | undefined> => {
	const dialog = get(skillSedimentPreviewDialogAtom);
	const previous = dialog?.proposal;
	if (!dialog?.open || dialog.mode !== "ready" || dialog.savedOutcome || previous?.action !== "update" || !previous.draft) return;
	const result = await desktopApi.skillSediment.materialize(previous.id);
	if (get(skillSedimentPreviewDialogAtom) !== dialog) return;
	if (!result.ok) return result;
	const next = result.value;
	if (
		next.id !== previous.id ||
		next.action !== "update" ||
		next.scope !== previous.scope ||
		next.projectId !== previous.projectId ||
		next.remoteHostId !== previous.remoteHostId ||
		next.suggestedTargetKind !== previous.suggestedTargetKind ||
		next.draft?.name !== previous.draft.name ||
		next.draft.basePath !== previous.draft.basePath
	) {
		return { ok: false, code: "managed-skill-changed" };
	}
	if (!next.draft.previewId || next.draft.previewId === previous.draft.previewId || !next.draft.baseHash || next.draft.baseContent === undefined) return { ok: false, code: "base-content-changed" };
	set(skillSedimentPreviewDialogAtom, { ...dialog, proposal: next });
	return result;
});

export const proposeSkillSedimentFromMemoryAtom = atom(null, (get, set, projectId?: string) => requestPreview(get, set, projectId ? `memory:${projectId}` : "memory:global", () => desktopApi.skillSediment.proposeFromMemory(projectId ? { projectId } : undefined)));
