/**
 * 技能沉淀 IPC 通道子表：由 src/shared/ipc.ts 展开组装，
 * 并登记在 scripts/check-ipc-wiring.mjs 的 CHANNEL_MODULES 中。
 */
export const skillSedimentIpc = {
	skillSedimentStatus: "skill-sediment:status",
	skillSedimentList: "skill-sediment:list",
	skillSedimentTrigger: "skill-sediment:trigger",
	skillSedimentMaterialize: "skill-sediment:materialize",
	skillSedimentApprove: "skill-sediment:approve",
	skillSedimentDismiss: "skill-sediment:dismiss",
	skillSedimentDeleteProposal: "skill-sediment:delete-proposal",
	skillSedimentUnmuteAll: "skill-sediment:unmute-all",
	skillSedimentCancel: "skill-sediment:cancel",
	skillSedimentResetCooldown: "skill-sediment:reset-cooldown",
	skillSedimentListManaged: "skill-sediment:list-managed",
	skillSedimentArchive: "skill-sediment:archive",
	skillSedimentRestore: "skill-sediment:restore",
	skillSedimentProposeFromMemory: "skill-sediment:propose-from-memory",
	skillSedimentChanged: "skill-sediment:changed",
} as const;
