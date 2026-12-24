/**
 * 未发送草稿的本机持久化：按会话一个 localStorage key + 防抖写入。
 *
 * 只存文本草稿（附件/引用等运行时态不落盘）。上限保护防止单条超大粘贴撑爆
 * localStorage（超限直接移除该键，不静默截断）。空串 = 立即删除，发送/清空即时生效。
 * 所有读写吞掉存储异常（隐私模式/配额满），不能影响输入框本身。
 */
export const COMPOSER_DRAFT_STORAGE_PREFIX = "pid:composer-draft:";
export const COMPOSER_DRAFT_PERSIST_DELAY_MS = 250;
export const COMPOSER_DRAFT_MAX_CHARS = 200_000;

export type ComposerDraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const pendingTimers = new Map<string, { value: string; timer: number }>();

function defaultStorage(): ComposerDraftStorage | null {
	if (typeof window === "undefined") return null;
	try {
		return window.localStorage ?? null;
	} catch {
		return null;
	}
}

function storageKey(sessionId: string): string {
	return COMPOSER_DRAFT_STORAGE_PREFIX + sessionId;
}

export function readPersistedComposerDraft(sessionId: string, storage: ComposerDraftStorage | null = defaultStorage()): string {
	if (!sessionId || !storage) return "";
	try {
		const raw = storage.getItem(storageKey(sessionId));
		return typeof raw === "string" ? raw : "";
	} catch {
		return "";
	}
}

export function writePersistedComposerDraftNow(sessionId: string, value: string, storage: ComposerDraftStorage | null = defaultStorage()): void {
	const pending = pendingTimers.get(sessionId);
	if (pending) {
		if (typeof window !== "undefined") window.clearTimeout(pending.timer);
		pendingTimers.delete(sessionId);
	}
	if (!sessionId || !storage) return;
	try {
		if (!value || value.length > COMPOSER_DRAFT_MAX_CHARS) storage.removeItem(storageKey(sessionId));
		else storage.setItem(storageKey(sessionId), value);
	} catch {
		/* 存储不可用或配额不足：静默降级为纯内存草稿 */
	}
}

export function schedulePersistedComposerDraft(sessionId: string, value: string): void {
	if (!sessionId) return;
	// 空串（发送成功 / 清空）立即删键，不等防抖——否则紧接着重启会复活已发出的内容。
	if (!value) {
		writePersistedComposerDraftNow(sessionId, "");
		return;
	}
	if (typeof window === "undefined") return;
	const existing = pendingTimers.get(sessionId);
	if (existing) window.clearTimeout(existing.timer);
	const timer = window.setTimeout(() => {
		pendingTimers.delete(sessionId);
		writePersistedComposerDraftNow(sessionId, value);
	}, COMPOSER_DRAFT_PERSIST_DELAY_MS);
	pendingTimers.set(sessionId, { value, timer });
}

export function removePersistedComposerDraft(sessionId: string): void {
	writePersistedComposerDraftNow(sessionId, "");
}

export function flushPendingComposerDrafts(): void {
	for (const [sessionId, pending] of [...pendingTimers.entries()]) {
		writePersistedComposerDraftNow(sessionId, pending.value);
	}
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
	window.addEventListener("pagehide", flushPendingComposerDrafts);
	if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
		document.addEventListener("visibilitychange", () => {
			if (document.visibilityState === "hidden") flushPendingComposerDrafts();
		});
	}
}
