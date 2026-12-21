import { atom } from "jotai";

/** 侧栏点开的远程电脑会话。只读，不进本机会话运行时。 */
export type RemoteSessionView = {
	computerId: string;
	projectId: string;
	sessionId: string;
};

export const remoteSessionViewAtom = atom<RemoteSessionView | null>(null);
