import { atom } from "jotai";
import { atomFamily } from "jotai/utils";
import { sessionSendStateBySessionIdAtomFamily } from "./composer-atoms";
import { registerSessionFamilyForDisposal } from "./session-family-registry";
import { sessionMessagesCacheAtom, sessionRecordsAtom } from "./session-state-atoms";

/** 首发一旦进入投递就固定目录和后端；仅预热 runtime 的空会话仍可修改。 */
export const sessionComposerContextLockedAtomFamily = registerSessionFamilyForDisposal(
	atomFamily((sessionId: string) =>
		atom((get) => {
			const { status } = get(sessionSendStateBySessionIdAtomFamily(sessionId));
			return status === "activating" || status === "sending" || status === "unknown" || get(sessionRecordsAtom)[sessionId]?.status === "active" || get(sessionMessagesCacheAtom)[sessionId]?.messages.some((message) => message.role === "user") === true;
		}),
	),
);
