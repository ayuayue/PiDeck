import { atom } from "jotai";
import { availableAcpTools } from "../../../shared/acpToolPresets";
import type { AcpToolConfig } from "../../../shared/types/acp";
import type { Project } from "../../../shared/types";

export const acpEnabledAtom = atom<boolean>(false);
export const savedAcpToolsAtom = atom<AcpToolConfig[]>([]);
export const localAcpToolsAtom = atom<AcpToolConfig[]>([]);
export const acpToolsAtom = atom((get) => availableAcpTools(get(savedAcpToolsAtom), get(localAcpToolsAtom)));
/** 原生 ACP 外部 CLI 会话按需接入弹窗的目标项目（null = 关闭）。 */
export const acpImportProjectAtom = atom<Project | null>(null);
