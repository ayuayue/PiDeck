import { atom } from "jotai";
import { availableAcpTools } from "../../../shared/acpToolPresets";
import type { AcpToolConfig } from "../../../shared/types/acp";

export const acpEnabledAtom = atom<boolean>(false);
export const savedAcpToolsAtom = atom<AcpToolConfig[]>([]);
export const localAcpToolsAtom = atom<AcpToolConfig[]>([]);
export const acpToolsAtom = atom((get) => availableAcpTools(get(savedAcpToolsAtom), get(localAcpToolsAtom)));
