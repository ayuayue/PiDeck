/**
 * 手机原生通知的纯差分。首帧只播种，避免把已经在跑的会话当成刚完成。
 * 忙碌口径与侧栏状态点一致：running / starting / pending / waiting。
 */

const BUSY_STATUSES = new Set(["running", "starting", "pending", "waiting"]);

export type AlertState = {
	sessions?: Array<{ id?: string; title?: string }>;
	runtimes?: Array<{ sessionId?: string; status?: string }>;
	pendingUiRequests?: Array<{ sessionId?: string; requestId?: string; title?: string }>;
};

export type NativeAlert = {
	kind: "ask" | "done";
	sessionId: string;
	sessionTitle: string;
	question: string;
};

export type AlertMemory = {
	busy: ReadonlySet<string>;
	asks: ReadonlySet<string>;
};

export function readAlertMemory(state: AlertState): AlertMemory {
	const busy = new Set<string>();
	for (const runtime of state.runtimes ?? []) {
		if (runtime.sessionId && BUSY_STATUSES.has(runtime.status ?? "")) busy.add(runtime.sessionId);
	}
	const asks = new Set<string>();
	for (const request of state.pendingUiRequests ?? []) {
		if (request.requestId) asks.add(request.requestId);
	}
	return { busy, asks };
}

export function diffNativeAlerts(previous: AlertMemory | null, state: AlertState): { memory: AlertMemory; alerts: NativeAlert[] } {
	const memory = readAlertMemory(state);
	if (!previous) return { memory, alerts: [] };
	const titles = new Map<string, string>();
	for (const session of state.sessions ?? []) {
		if (session.id) titles.set(session.id, session.title?.trim() || "");
	}
	const alerts: NativeAlert[] = [];
	for (const sessionId of previous.busy) {
		if (memory.busy.has(sessionId)) continue;
		alerts.push({ kind: "done", sessionId, sessionTitle: titles.get(sessionId) || "", question: "" });
	}
	for (const request of state.pendingUiRequests ?? []) {
		if (!request.sessionId || !request.requestId || previous.asks.has(request.requestId)) continue;
		alerts.push({ kind: "ask", sessionId: request.sessionId, sessionTitle: titles.get(request.sessionId) || "", question: request.title?.trim() || "" });
	}
	return { memory, alerts };
}

/** 同一会话的同类通知复用 id，后到的覆盖前一条，避免锁屏上叠一串。 */
export function notificationId(kind: string, sessionId: string): number {
	let hash = 2166136261;
	const text = `${kind}\0${sessionId}`;
	for (let index = 0; index < text.length; index++) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 16777619);
	}
	return ((hash >>> 0) % 2_000_000_000) + 1;
}

/**
 * 前台且正看着该会话时不发：页面里已经有提问条。
 * 后台，或回到前台后补上离开期间漏掉的变化，都要发。
 * 前台但问的是另一个会话，仍发 ask，否则侧栏外的提问会被漏掉。
 */
export function shouldPostNativeAlert(input: { active: boolean; catchUp: boolean; kind: NativeAlert["kind"]; sessionId: string; visibleSessionId: string }): boolean {
	if (!input.active || input.catchUp) return true;
	return input.kind === "ask" && input.sessionId !== input.visibleSessionId;
}
