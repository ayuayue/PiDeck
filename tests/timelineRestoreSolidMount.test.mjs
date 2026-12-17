/**
 * 会话切换的恢复期曾无条件退回 solid（整表真实挂载）：
 *   useSessionTimelineController 的 navBlockingVirtualization = restorePhase !== "complete"，
 *   而 restorePhase 在每次 owner 切换的 render 里都被重置成 pending，
 *   VirtualRunList 的 solid 分支又是 `entries.map(...)` —— 于是**每次切会话都会把整个会话
 *   （基准里 40 轮）挂一遍，再随 restorePhase=complete 整棵卸载**，纯 O(会话轮数) 的无谓分配。
 *
 * solid 只对「按 [data-message-id] 查行」的锚点恢复有意义（useTimelineScrollAnchor 的 anchor
 * 分支）；无锚点恢复只调 scrollToBottom，不查 DOM。本测试锁定这一点：
 *   - 无锚点首帧：虚拟化保持开启（不再整表挂载），跟随态仍是贴底；
 *   - 有锚点首帧：保留 solid，目标行必须能查到。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { atom, createStore } from "jotai/vanilla";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const SESSION_ID = "session-solid-mount";

const policy = loadTsCommonJs("src/renderer/src/hooks/session/timeline/timelineSurfacePolicy.ts");

test("无锚点恢复不需要 solid：restorePhase=pending 也保持虚拟化", () => {
	assert.equal(policy.timelineRestoreNeedsSolidMount("pending", undefined), false);
});

test("有锚点恢复仍要 solid：pending 期必须把目标行挂进 DOM", () => {
	assert.equal(policy.timelineRestoreNeedsSolidMount("pending", { sessionId: SESSION_ID, messageId: "m-42", offsetTop: 12 }), true);
});

test("恢复完成即交回虚拟化", () => {
	assert.equal(policy.timelineRestoreNeedsSolidMount("complete", undefined), false);
	assert.equal(policy.timelineRestoreNeedsSolidMount("complete", { sessionId: SESSION_ID, messageId: "m-42", offsetTop: 12 }), false);
});

/** 确定性宿主：mock React 槽位 + 真实 Jotai store（读走 store.get，写走 store.set）。 */
function harness() {
	const store = createStore();
	const host = quickMessageHookHost();
	const setters = new Map();
	const stubs = {
		// 被动 effect 关闭：本文件只断言首帧决策（恢复编排在 passive effect 里）。
		react: { ...host.react, useEffect: () => {}, useLayoutEffect: host.react.useEffect, useMemo: (factory, deps) => host.react.useCallback(factory, deps)() },
		jotai: {
			atom,
			useAtomValue: (value) => store.get(value),
			useStore: () => store,
			useSetAtom: (value) => {
				if (!setters.has(value)) setters.set(value, (...args) => store.set(value, ...args));
				return setters.get(value);
			},
		},
		"../atoms": {},
		"../i18n": { t: (key) => key },
		"../desktopApi": { desktopApi: { sessions: { readRecordMessagePage: async () => ({ messages: [], total: 0, nextBefore: null }) } } },
	};
	const load = createTsSandbox({ stubs, globals: { window: {} } });
	const atoms = load("src/renderer/src/atoms/session-atoms.ts");
	const selectors = load("src/renderer/src/atoms/session-selectors.ts");
	const timelineAtoms = load("src/renderer/src/atoms/session-timeline-atoms.ts");
	stubs["../atoms"] = { ...atoms, ...selectors, ...timelineAtoms };
	const { useSessionTimelineController } = load("src/renderer/src/hooks/useSessionTimelineController.ts");
	store.set(atoms.sessionRecordsAtom, {
		[SESSION_ID]: { id: SESSION_ID, projectId: "project-a", title: "History", source: "pi", backend: "pi", environment: "native", status: "active", filePath: "C:/project/session.jsonl", messageCount: 0, createdAt: 1, updatedAt: 1 },
	});
	store.set(atoms.sessionTabIdsAtom, [SESSION_ID]);
	const render = () => host.render(() => useSessionTimelineController({ sessionId: SESSION_ID }));
	return { store, host, render, timelineAtoms };
}

test("切会话无锚点：首帧不整表挂载，仍然贴底跟随", () => {
	const h = harness();
	const first = h.render();
	assert.equal(first.navBlockingVirtualization, false, "无锚点恢复不该退回 solid 整表挂载");
	// 行为不变：无锚点 = 切走时在底部 / 从未阅读 → 贴底跟随、不露回底按钮。
	assert.equal(first.autoScroll, true);
	assert.equal(first.showScrollToBottom, false);
	h.host.unmount();
});

test("切会话有锚点：首帧保留 solid，恢复能按 id 查到行", () => {
	const h = harness();
	const anchor = { sessionId: SESSION_ID, messageId: "m-42", offsetTop: 12, windowTurns: 9 };
	h.store.set(h.timelineAtoms.sessionScrollAnchorByIdAtom, { [SESSION_ID]: anchor });
	const first = h.render();
	assert.equal(first.navBlockingVirtualization, true, "锚点恢复依赖 DOM 查行，必须保留 solid");
	// 有锚点 = 上滚阅读态：关闭跟底、露出回底按钮（行为不变）。
	assert.equal(first.autoScroll, false);
	assert.equal(first.showScrollToBottom, true);
	h.host.unmount();
});
