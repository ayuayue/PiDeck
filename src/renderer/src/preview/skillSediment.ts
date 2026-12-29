import type { PiDesktopApi } from "../../../preload";
import { noop } from "./fixtures";

/** 预览模式技能沉淀桩：无主进程文件系统与补全侧车，只返回空态与 unsupported。 */
export function createSkillSedimentPreview(): Pick<PiDesktopApi, "skillSediment"> {
	return {
		skillSediment: {
			status: async () => ({
				ok: true as const,
				value: {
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
				},
			}),
			list: async () => ({ ok: true as const, value: [] }),
			trigger: async () => ({ ok: false as const, code: "unsupported" }),
			materialize: async () => ({ ok: false as const, code: "unsupported" }),
			approve: async () => ({ ok: false as const, code: "unsupported" }),
			dismiss: async () => ({ ok: false as const, code: "unsupported" }),
			deleteProposal: async () => ({ ok: false as const, code: "unsupported" }),
			unmuteAll: async () => ({ ok: false as const, code: "unsupported" }),
			cancel: async () => ({ ok: true as const, value: null }),
			resetCooldown: async () => ({
				ok: true as const,
				value: {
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
				},
			}),
			listManaged: async () => ({ ok: true as const, value: [] }),
			archive: async () => ({ ok: false as const, code: "unsupported" }),
			restore: async () => ({ ok: false as const, code: "unsupported" }),
			proposeFromMemory: async () => ({ ok: false as const, code: "unsupported" }),
			onChanged: noop,
		},
	};
}
