/**
 * preload skillSediment 域：技能沉淀提案、物化、审批、忽略与冷却管理。
 */

import { ipcRenderer } from "electron";
import { ipcChannels } from "../../shared/ipc";
import type { SkillSedimentApproveInput, SkillSedimentApproveOutcome, SkillSedimentChangedEvent, SkillSedimentHistoryStatus, SkillSedimentListFilter, SkillSedimentManagedEntry, SkillSedimentProposal, SkillSedimentProposeFromMemoryInput, SkillSedimentResult, SkillSedimentStatus } from "../../shared/types/skillSediment";
import { subscribe } from "./ipcHelpers";

export const skillSedimentApi = {
	skillSediment: {
		status: () => ipcRenderer.invoke(ipcChannels.skillSedimentStatus) as Promise<SkillSedimentResult<SkillSedimentStatus>>,
		list: (filter?: SkillSedimentListFilter) => ipcRenderer.invoke(ipcChannels.skillSedimentList, filter) as Promise<SkillSedimentResult<SkillSedimentProposal[]>>,
		trigger: (sessionId: string) => ipcRenderer.invoke(ipcChannels.skillSedimentTrigger, sessionId) as Promise<SkillSedimentResult<SkillSedimentProposal>>,
		materialize: (proposalId: string) => ipcRenderer.invoke(ipcChannels.skillSedimentMaterialize, proposalId) as Promise<SkillSedimentResult<SkillSedimentProposal>>,
		approve: (input: SkillSedimentApproveInput) => ipcRenderer.invoke(ipcChannels.skillSedimentApprove, input) as Promise<SkillSedimentResult<SkillSedimentApproveOutcome>>,
		dismiss: (proposalId: string) => ipcRenderer.invoke(ipcChannels.skillSedimentDismiss, proposalId) as Promise<SkillSedimentResult<SkillSedimentProposal>>,
		deleteProposal: (proposalId: string, expectedStatus: SkillSedimentHistoryStatus): Promise<SkillSedimentResult<null>> => ipcRenderer.invoke(ipcChannels.skillSedimentDeleteProposal, proposalId, expectedStatus),
		unmuteAll: (): Promise<SkillSedimentResult<SkillSedimentStatus>> => ipcRenderer.invoke(ipcChannels.skillSedimentUnmuteAll),
		cancel: () => ipcRenderer.invoke(ipcChannels.skillSedimentCancel) as Promise<SkillSedimentResult<null>>,
		resetCooldown: (sessionId?: string) => ipcRenderer.invoke(ipcChannels.skillSedimentResetCooldown, sessionId) as Promise<SkillSedimentResult<SkillSedimentStatus>>,
		listManaged: () => ipcRenderer.invoke(ipcChannels.skillSedimentListManaged) as Promise<SkillSedimentResult<SkillSedimentManagedEntry[]>>,
		archive: (managedId: string) => ipcRenderer.invoke(ipcChannels.skillSedimentArchive, managedId) as Promise<SkillSedimentResult<SkillSedimentManagedEntry>>,
		restore: (managedId: string) => ipcRenderer.invoke(ipcChannels.skillSedimentRestore, managedId) as Promise<SkillSedimentResult<SkillSedimentManagedEntry>>,
		proposeFromMemory: (input?: SkillSedimentProposeFromMemoryInput) => ipcRenderer.invoke(ipcChannels.skillSedimentProposeFromMemory, input) as Promise<SkillSedimentResult<SkillSedimentProposal>>,
		onChanged: (callback: (event: SkillSedimentChangedEvent) => void) => subscribe(ipcChannels.skillSedimentChanged, callback),
	},
};
