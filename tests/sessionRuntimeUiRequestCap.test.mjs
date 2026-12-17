/**
 * 运行时 UI 请求表的有界化（2026-12 长跑内存轮）。
 *
 * 一个常驻 agent 一晚上可以问几百次（ask / confirm / batch），每次请求体都带题干与
 * 选项。旧实现把 completed / cancelled 条目一直挂在会话状态里，直到 detach 才消失。
 * 新契约：pending / responding 全留（答题与回滚依赖），已结束只留最近 20 条。
 * 这里同时验证「截断不会动活跃请求」与「占用/回滚仍按原语义工作」。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const atoms = loadTsCommonJs("src/renderer/src/atoms/session-runtime-ui-atoms.ts");

const LIMIT = atoms.SESSION_RUNTIME_UI_COMPLETED_LIMIT;
const event = (payload) => ({ kind: "event", sessionId: "s1", agentId: "agent-1", runtimeGeneration: 1, sourceChannel: "agents:ui-request", payload });
const ask = (requestId) => ({ requestId, method: "select", title: requestId, options: ["A", "B"] });
const answer = (requestId) => ({ requestId, method: "select", completed: true, value: "A" });

test("capCompletedRuntimeUiRequests 只截断已结束请求且保持键顺序", () => {
	const requests = {};
	requests.pending = { status: "pending" };
	requests.responding = { status: "responding" };
	for (let index = 0; index < LIMIT + 5; index += 1) requests[`done-${index}`] = { status: "completed" };
	requests.cancelledTail = { status: "cancelled" };

	const capped = atoms.capCompletedRuntimeUiRequests(requests);
	const ids = Object.keys(capped);
	assert.deepEqual(ids.slice(0, 2), ["pending", "responding"]);
	assert.equal(ids.filter((id) => id.startsWith("done-")).length, LIMIT - 1);
	assert.equal(ids.includes("done-0"), false, "最旧的已结束条目先丢");
	assert.equal(ids.includes("done-4"), false);
	assert.equal(ids.includes("done-5"), false, "丢弃数 = 26 - 20 = 6，done-5 也在其中");
	assert.equal(ids.includes("done-6"), true);
	assert.equal(ids.includes("cancelledTail"), true, "最近的 cancelled 保留");
	assert.equal(ids.length, 2 + LIMIT);
	// 未超限：原引用返回，调用方不必为无淘汰场景多拷贝
	const small = { only: { status: "completed" } };
	assert.equal(atoms.capCompletedRuntimeUiRequests(small), small);
});

test("归约路径按 20 条封顶，pending 永不被挤出", () => {
	let ui;
	for (let index = 0; index < LIMIT + 8; index += 1) {
		ui = atoms.applySessionRuntimeUiEvent(ui, event(ask(`ask-${index}`)), ask(`ask-${index}`), false);
		ui = atoms.applySessionRuntimeUiEvent(ui, event(answer(`ask-${index}`)), answer(`ask-${index}`), false);
	}
	// 一个还没回答的活跃请求：后续归约不能把它挤掉
	ui = atoms.applySessionRuntimeUiEvent(ui, event(ask("still-open")), ask("still-open"), false);
	ui = atoms.applySessionRuntimeUiEvent(ui, event(answer("late")), answer("late"), false);
	const ids = Object.keys(ui.requests);
	assert.equal(ui.requests["still-open"].status, "pending");
	assert.ok(ids.includes("still-open"));
	assert.ok(ids.length <= LIMIT + 1, `已结束请求必须收敛到 ${LIMIT} 条以内，实际 ${ids.length}`);
	assert.ok(ids.includes(`ask-${LIMIT + 7}`), "最新已结束请求保留");
	assert.equal(ids.includes("ask-0"), false, "最旧已结束请求被回收");
});

test("截断不影响占用 / 回滚活跃请求", () => {
	const store = createStore();
	let ui;
	for (let index = 0; index < LIMIT + 3; index += 1) {
		ui = atoms.applySessionRuntimeUiEvent(ui, event(ask(`ask-${index}`)), ask(`ask-${index}`), false);
		ui = atoms.applySessionRuntimeUiEvent(ui, event(answer(`ask-${index}`)), answer(`ask-${index}`), false);
	}
	ui = atoms.applySessionRuntimeUiEvent(ui, event(ask("open")), ask("open"), false);
	// 直接以相同的归约结果作为 store 状态，验证两个写 atom 的前置条件
	store.set(atoms.sessionRuntimeUiByIdAtom, { s1: ui });
	const binding = { sessionId: "s1", requestId: "open", agentId: "agent-1", runtimeGeneration: 1 };
	assert.equal(store.set(atoms.claimSessionRuntimeUiResponseAtom, binding), true);
	assert.equal(store.get(atoms.sessionRuntimeUiByIdAtom).s1.requests.open.status, "responding");
	assert.equal(store.set(atoms.rollbackSessionRuntimeUiResponseAtom, binding), true);
	assert.equal(store.get(atoms.sessionRuntimeUiByIdAtom).s1.requests.open.status, "pending");
});
