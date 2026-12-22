import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function memoryStorage() {
	const values = new Map();
	return {
		values,
		getItem: (key) => (values.has(key) ? values.get(key) : null),
		setItem: (key, value) => values.set(key, String(value)),
		removeItem: (key) => values.delete(key),
	};
}

function loadAtoms(storage) {
	return loadTsCommonJs("src/renderer/src/atoms/composer-atoms.ts", {
		stubs: { "./session-atoms": { currentSessionIdAtom: { debugLabel: "currentSessionIdAtom" } } },
		globals: {
			window: { localStorage: storage, addEventListener() {}, setTimeout, clearTimeout },
			setTimeout,
			clearTimeout,
		},
	});
}

test("draft persistence utility: roundtrip, empty clears, oversize is rejected", () => {
	const storage = memoryStorage();
	const persistence = loadTsCommonJs("src/renderer/src/utils/composerDraftPersistence.ts");
	assert.equal(persistence.readPersistedComposerDraft("session-a", storage), "");
	persistence.writePersistedComposerDraftNow("session-a", "hello", storage);
	assert.equal(persistence.readPersistedComposerDraft("session-a", storage), "hello");
	assert.equal(storage.getItem(persistence.COMPOSER_DRAFT_STORAGE_PREFIX + "session-a"), "hello");

	persistence.writePersistedComposerDraftNow("session-a", "", storage);
	assert.equal(persistence.readPersistedComposerDraft("session-a", storage), "");
	assert.equal(storage.values.size, 0, "empty draft must delete the storage key");

	const oversize = "x".repeat(persistence.COMPOSER_DRAFT_MAX_CHARS + 1);
	persistence.writePersistedComposerDraftNow("session-big", oversize, storage);
	assert.equal(persistence.readPersistedComposerDraft("session-big", storage), "", "oversize drafts must not be truncated/saved");
});

test("draft atoms debounce writes, clear on send/remove, move on promote, and hydrate across restart", async () => {
	const storage = memoryStorage();
	const atoms = loadAtoms(storage);
	const store = createStore();
	const key = "pid:composer-draft:";
	store.set(atoms.setSessionDraftAtom, { sessionId: "session-a", value: "typing..." });
	assert.equal(storage.getItem(key + "session-a"), null, "typing is debounced, not written synchronously");

	// 防抖期满后落盘
	await new Promise((resolve) => setTimeout(resolve, 320));
	assert.equal(storage.getItem(key + "session-a"), "typing...");

	// 新进程：新模块实例 + 新 store 通过 hydrate 恢复草稿
	const restartedAtoms = loadAtoms(storage);
	const restartedStore = createStore();
	restartedStore.set(restartedAtoms.hydrateSessionDraftAtom, "session-a");
	assert.equal(restartedStore.get(restartedAtoms.sessionDraftByIdAtom)["session-a"], "typing...");

	// 发送/清空：立即删键
	store.set(atoms.setSessionDraftAtom, { sessionId: "session-a", value: "" });
	assert.equal(storage.getItem(key + "session-a"), null);

	// 提升虚拟会话：旧键删除，新键接手
	store.set(atoms.setSessionDraftAtom, { sessionId: "renderer:guide-bootstrap", value: "first prompt" });
	store.set(atoms.promoteSessionComposerStateAtom, { fromSessionId: "renderer:guide-bootstrap", toSessionId: "real-session" });
	assert.equal(storage.getItem(key + "renderer:guide-bootstrap"), null);
	assert.equal(storage.getItem(key + "real-session"), "first prompt");

	// 删除会话：清掉持久化键
	store.set(atoms.removeSessionComposerStateAtom, "real-session");
	assert.equal(storage.getItem(key + "real-session"), null);
});

test("draft persistence key uses a stable prefix per session", () => {
	const persistence = loadTsCommonJs("src/renderer/src/utils/composerDraftPersistence.ts");
	assert.equal(persistence.COMPOSER_DRAFT_STORAGE_PREFIX + "session-a", "pid:composer-draft:session-a");
	assert.ok(persistence.COMPOSER_DRAFT_PERSIST_DELAY_MS > 0);
});
