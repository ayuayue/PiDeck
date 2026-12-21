import { joinMobileApi } from "../../shared/publicMobileRelay";
import type { RemoteStreamEvent } from "../../shared/types/remoteComputerStream";

export type { RemoteStreamEvent };

const SESSION_ID = /^[^/\\]{1,200}$/;

/** 订阅另一台 PiDeck 的会话 SSE。主进程代订，不把设备令牌交给渲染层。 */
export async function openRemoteComputerStream(input: {
	computerId: string;
	sessionId: string;
	origin: string;
	token: string;
	signal: AbortSignal;
	fetchImpl: typeof fetch;
	onEvent: (event: RemoteStreamEvent) => void;
}): Promise<void> {
	if (!SESSION_ID.test(input.sessionId)) throw new Error("invalid remote session");
	const response = await input.fetchImpl(joinMobileApi(input.origin, `/api/sessions/${encodeURIComponent(input.sessionId)}/stream`), {
		headers: { authorization: `Bearer ${input.token}`, accept: "text/event-stream" },
		signal: input.signal,
	});
	if (response.status === 401) throw new Error("remote computer authorization expired");
	if (!response.ok || !response.body) throw new Error(`remote stream ${response.status}`);
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let pending = "";
	const emit = (block: string) => {
		const data = block
			.split("\n")
			.filter((line) => line.startsWith("data:"))
			.map((line) => line.slice(5).trimStart())
			.join("\n");
		if (!data) return;
		if (data === "[DONE]") {
			input.onEvent({ subscriptionId: "", computerId: input.computerId, sessionId: input.sessionId, kind: "done" });
			return;
		}
		try {
			input.onEvent({ subscriptionId: "", computerId: input.computerId, sessionId: input.sessionId, kind: "frame", frame: JSON.parse(data) });
		} catch {
			input.onEvent({ subscriptionId: "", computerId: input.computerId, sessionId: input.sessionId, kind: "error", message: "invalid remote stream frame" });
		}
	};
	for (;;) {
		const chunk = await reader.read();
		if (chunk.done) break;
		pending += decoder.decode(chunk.value, { stream: true });
		const blocks = pending.split("\n\n");
		pending = blocks.pop() ?? "";
		for (const block of blocks) emit(block);
	}
	if (pending.trim()) emit(pending);
}
