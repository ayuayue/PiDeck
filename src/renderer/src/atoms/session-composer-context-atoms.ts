import { atom } from "jotai";
import { atomFamily } from "jotai-family";
import { sessionSendStateBySessionIdAtomFamily } from "./composer-atoms";
import { registerSessionFamilyForDisposal } from "./session-family-registry";
import { sessionMessagesCacheAtom, sessionRecordsAtom } from "./session-state-atoms";

/** 首发一旦进入投递就固定目录和后端；仅预热 runtime 的空会话仍可修改。 */
export const sessionComposerContextLockedAtomFamily = registerSessionFamilyForDisposal(
	atomFamily((sessionId: string) =>
		atom((get) => {
			const { status } = get(sessionSendStateBySessionIdAtomFamily(sessionId));
			const record = get(sessionRecordsAtom)[sessionId];
			return status === "activating" || status === "sending" || status === "unknown" || record?.status === "active" || (record?.messageCount ?? 0) > 0 || get(sessionMessagesCacheAtom)[sessionId]?.messages.some((message) => message.role === "user") === true;
		}),
	),
);
