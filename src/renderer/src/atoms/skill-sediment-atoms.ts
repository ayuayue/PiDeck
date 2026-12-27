/**
 * 技能沉淀 Jotai 状态层：主进程 SedimentStore 为唯一真值，这里只做镜像与弹窗协调。
 */

import { atom } from "jotai";
import type { SkillSedimentApproveOutcome, SkillSedimentManagedEntry, SkillSedimentProposal, SkillSedimentStatus } from "../../../shared/types/skillSediment";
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

/** 手动从指定会话触发技能沉淀（Stage 1 → Stage 2，打开预览弹窗）。 */
export const triggerSkillSedimentForSessionAtom = atom(null, async (_get, set, sessionId: string) => {
	set(skillSedimentPreviewDialogAtom, { open: true, mode: "loading", sessionId });
	try {
		const res = await desktopApi.skillSediment.trigger(sessionId);
		if (!res.ok) {
			set(skillSedimentPreviewDialogAtom, { open: true, mode: "error", sessionId, errorCode: res.code, errorDetail: res.detail });
			return;
		}
		set(skillSedimentPreviewDialogAtom, { open: true, mode: "ready", sessionId, proposal: res.value });
	} catch {
		set(skillSedimentPreviewDialogAtom, { open: true, mode: "error", sessionId, errorCode: "operation-failed" });
	}
});

/** 打开已有提案预览；无 draft 时先按需执行 Stage 2 物化。 */
export const openSkillSedimentProposalPreviewAtom = atom(null, async (_get, set, proposal: SkillSedimentProposal) => {
	if (proposal.draft && proposal.status === "ready") {
		set(skillSedimentPreviewDialogAtom, { open: true, mode: "ready", sessionId: proposal.sessionId, proposal });
		return;
	}
	set(skillSedimentPreviewDialogAtom, { open: true, mode: "loading", sessionId: proposal.sessionId, proposal });
	try {
		const res = await desktopApi.skillSediment.materialize(proposal.id);
		if (!res.ok) {
			set(skillSedimentPreviewDialogAtom, { open: true, mode: "error", sessionId: proposal.sessionId, proposal, errorCode: res.code, errorDetail: res.detail });
			return;
		}
		set(skillSedimentPreviewDialogAtom, { open: true, mode: "ready", sessionId: proposal.sessionId, proposal: res.value });
	} catch {
		set(skillSedimentPreviewDialogAtom, { open: true, mode: "error", sessionId: proposal.sessionId, proposal, errorCode: "operation-failed" });
	}
});

/** 从长期记忆聚类提炼 Skill 提案并打开预览弹窗。 */
export const proposeSkillSedimentFromMemoryAtom = atom(null, async (_get, set, projectId?: string) => {
	set(skillSedimentPreviewDialogAtom, { open: true, mode: "loading", sessionId: projectId ? `memory:${projectId}` : "memory:global" });
	try {
		const res = await desktopApi.skillSediment.proposeFromMemory(projectId ? { projectId } : undefined);
		if (!res.ok) {
			set(skillSedimentPreviewDialogAtom, { open: true, mode: "error", errorCode: res.code, errorDetail: res.detail });
			return;
		}
		set(skillSedimentPreviewDialogAtom, { open: true, mode: "ready", sessionId: res.value.sessionId, proposal: res.value });
	} catch {
		set(skillSedimentPreviewDialogAtom, { open: true, mode: "error", errorCode: "operation-failed" });
	}
});
