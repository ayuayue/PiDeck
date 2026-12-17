/**
 * 手机配对确认通道。不放进 `ipc.ts`：那份清单已到行数上限，新通道不能再往里加。
 */
export const mobilePairingIpc = {
	approval: "mobile:pairing-approval",
	answer: "mobile:pairing-approval-answer",
	dismiss: "mobile:pairing-approval-dismiss",
	pending: "mobile:pairing-approval-pending",
} as const;
