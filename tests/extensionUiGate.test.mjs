import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/** Deterministic timer handles expose retained callbacks without waiting for the 30-minute fallback. */
function createTimerClock() {
	const active = new Set();
	const scheduled = [];
	return {
		active,
		scheduled,
		setTimeout(callback, delay) {
			const timer = {
				callback,
				delay,
				unreferenced: false,
				unref() {
					this.unreferenced = true;
				},
			};
			scheduled.push(timer);
			active.add(timer);
			return timer;
		},
		clearTimeout(timer) {
			active.delete(timer);
		},
		fire(timer) {
			active.delete(timer);
			timer.callback();
		},
	};
}

/** Exercise the production UI gate with isolated protocol and timer sinks. */
function createHarness({ onUiRequest } = {}) {
	const clock = createTimerClock();
	const timers = { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout };
	const { ExtensionUiGate } = loadTsCommonJs("src/main/pi/extensionUiGate.ts", {
		globals: timers,
		stubs: { "node:timers": timers },
	});
	const requests = [];
	const responses = [];
	const warnings = [];
	const aborted = [];
	const gate = new ExtensionUiGate({
		emitUiRequest(payload) {
			requests.push(payload);
			onUiRequest?.(payload, gate);
		},
		getRuntimeTab: () => undefined,
		getClient: (agentId) => ({ sendRaw: (payload) => responses.push({ agentId, payload }) }),
		markAbortedDuringAsk: (agentId) => aborted.push(agentId),
		warn: (message, data) => warnings.push({ message, data }),
	});
	return { gate, clock, requests, responses, warnings, aborted };
}

test("answer releases the fallback UI timeout while preserving the response protocol", () => {
	const { gate, clock, requests, responses } = createHarness();
	gate.handleUIRequest("agent-a", { id: "ask-1", method: "confirm", title: "Continue?" });
	assert.equal(clock.active.size, 1);
	assert.equal(clock.scheduled[0].delay, 30 * 60 * 1000);
	assert.equal(clock.scheduled[0].unreferenced, true);

	gate.sendUIResponse("agent-a", "ask-1", { confirmed: true });

	assert.equal(clock.active.size, 0, "answered requests must not retain their timeout callback");
	assert.equal(gate.hasPendingUIRequests("agent-a"), false);
	assert.equal(responses.length, 1);
	assert.equal(responses[0].payload.type, "extension_ui_response");
	assert.equal(responses[0].payload.confirmed, true);
	assert.equal(requests.at(-1).completed, true);
});

test("answering after a touch still releases the rescheduled timeout exactly once", () => {
	const { gate, clock, responses } = createHarness();
	gate.handleUIRequest("agent-a", { id: "ask-1", method: "input", timeout: 1_000 });
	assert.equal(clock.active.size, 1);

	// 用户仍在作答：续期不得结算请求，只换一个新句柄
	assert.equal(gate.touchUIRequestTimeout("agent-a", "ask-1"), true);
	assert.equal(clock.active.size, 1, "续期必须释放旧句柄，不能堆叠两个超时");
	assert.equal(clock.scheduled.length, 2, "续期应重新排期一次");
	assert.equal(clock.scheduled[1].delay, 1_000, "续期沿用本请求自己的超时配置");
	assert.equal(responses.length, 0, "续期不是作答，不能给 pi 回包");
	assert.equal(gate.hasPendingUIRequests("agent-a"), true);

	gate.sendUIResponse("agent-a", "ask-1", { value: "done" });
	assert.equal(clock.active.size, 0);
	assert.equal(responses.length, 1);
});

test("touch is a no-op for answered or unknown requests", () => {
	const { gate, clock, responses } = createHarness();
	gate.handleUIRequest("agent-a", { id: "ask-1", method: "input", timeout: 1_000 });
	gate.sendUIResponse("agent-a", "ask-1", { value: "done" });

	// 已作答：再续期不能复活请求，也不能产生第二个超时句柄
	assert.equal(gate.touchUIRequestTimeout("agent-a", "ask-1"), false);
	assert.equal(clock.active.size, 0);
	assert.equal(responses.length, 1, "不得再写一次 extension_ui_response");

	// 不存在的请求 / 错误 agent 都返回 false（调用方据此静默，不当作错误）
	assert.equal(gate.touchUIRequestTimeout("agent-a", "ask-missing"), false);
	assert.equal(gate.touchUIRequestTimeout("agent-b", "ask-1"), false);
});

test("touching keeps a long-running custom answer alive past the original deadline", () => {
	const { gate, clock, responses, warnings } = createHarness();
	gate.handleUIRequest("agent-a", { id: "ask-1", method: "editor", title: "长回答" });
	const firstTimer = clock.scheduled.at(-1);

	// 模拟用户一直在写：每次续期都换句柄，旧句柄必须被 clearTimeout 释放
	for (let round = 0; round < 3; round += 1) {
		const before = clock.scheduled.at(-1);
		assert.equal(gate.touchUIRequestTimeout("agent-a", "ask-1"), true);
		assert.equal(clock.active.has(before), false, "续期必须清除旧句柄，否则旧期限仍会生效");
	}
	assert.equal(clock.active.has(firstTimer), false);
	assert.equal(clock.active.size, 1, "任意时刻只允许一个待触发的兜底句柄");

	const liveTimer = clock.scheduled.at(-1);
	clock.fire(liveTimer);
	// 最后一轮续期到期且用户仍未作答，才走兜底取消（含等待时间不受续期影响）
	assert.equal(responses.length, 1);
	assert.equal(responses[0].payload.cancelled, true);
	assert.ok(warnings.some((warning) => warning.message.includes("timed out")));
});

test("explicit cancellation releases only the answered UI timeout", () => {
	const { gate, clock, responses } = createHarness();
	gate.handleUIRequest("agent-a", { id: "ask-1", method: "input", timeout: 1_000 });
	gate.handleUIRequest("agent-a", { id: "ask-2", method: "input", timeout: 2_000 });
	const [first, second] = clock.scheduled;

	gate.sendUIResponse("agent-a", "ask-1", { cancelled: true });

	assert.equal(clock.active.has(first), false);
	assert.equal(clock.active.has(second), true, "another pending request keeps its deadline");
	assert.equal(gate.hasPendingUIRequests("agent-a"), true);
	assert.equal(responses[0].payload.cancelled, true);
});

test("abort cancellation releases every UI timeout for that agent without touching another agent", () => {
	const { gate, clock, requests, responses, aborted } = createHarness();
	gate.handleUIRequest("agent-a", { id: "ask-1", method: "input" });
	gate.handleUIRequest("agent-a", { id: "ask-2", method: "editor" });
	gate.handleUIRequest("agent-b", { id: "ask-1", method: "input" });
	const [first, second, other] = clock.scheduled;

	gate.cancelPendingUIRequests("agent-a");

	assert.equal(clock.active.has(first), false);
	assert.equal(clock.active.has(second), false);
	assert.equal(clock.active.has(other), true);
	assert.equal(gate.hasPendingUIRequests("agent-a"), false);
	assert.equal(gate.hasPendingUIRequests("agent-b"), true);
	assert.deepEqual(aborted, ["agent-a"]);
	assert.equal(responses.length, 2);
	assert.ok(responses.every(({ payload }) => payload.value === null));
	assert.equal(requests.filter((request) => request.completed && request.cancelled).length, 2);
});

test("agent cleanup releases pending UI timeouts even without sending protocol responses", () => {
	const { gate, clock, responses } = createHarness();
	gate.handleUIRequest("agent-a", { id: "ask-1", method: "input" });
	gate.handleUIRequest("agent-a", { id: "ask-2", method: "editor" });
	gate.handleUIRequest("agent-b", { id: "ask-1", method: "input" });
	const [first, second, other] = clock.scheduled;

	gate.clearAgent("agent-a");
	gate.clearAgent("agent-a");

	assert.equal(clock.active.has(first), false);
	assert.equal(clock.active.has(second), false);
	assert.equal(clock.active.has(other), true);
	assert.equal(gate.hasPendingUIRequests("agent-a"), false);
	assert.equal(responses.length, 0, "a destroyed runtime cannot receive cancellation packets");
});

test("a reused UI request id replaces its deadline and ignores the old timeout callback", () => {
	const { gate, clock, responses, warnings } = createHarness();
	gate.handleUIRequest("agent-a", { id: "ask-1", method: "input", timeout: 1_000 });
	const previous = clock.scheduled[0];
	gate.handleUIRequest("agent-a", { id: "ask-1", method: "input", timeout: 2_000 });
	const current = clock.scheduled[1];

	assert.equal(clock.active.has(previous), false, "replacement must release the previous request deadline");
	assert.equal(clock.active.has(current), true);
	clock.fire(previous);
	assert.equal(responses.length, 0, "a stale timeout must not cancel a newer request sharing the same id");
	assert.equal(warnings.length, 0);
	assert.equal(gate.hasPendingUIRequests("agent-a"), true);

	clock.fire(current);
	assert.equal(responses.length, 1);
	assert.equal(responses[0].payload.cancelled, true);
	assert.equal(warnings[0].data.timeoutMs, 2_000);
	assert.equal(clock.active.size, 0);
	assert.equal(gate.hasPendingUIRequests("agent-a"), false);
});

test("UI requests answered synchronously while being emitted do not retain a timeout", () => {
	const { gate, clock, responses } = createHarness({
		onUiRequest(payload, currentGate) {
			if (!payload.completed) currentGate.sendUIResponse(payload.agentId, payload.requestId, { cancelled: true });
		},
	});

	gate.handleUIRequest("agent-a", { id: "ask-1", method: "input" });

	assert.equal(gate.hasPendingUIRequests("agent-a"), false);
	assert.equal(responses.length, 1);
	assert.equal(clock.active.size, 0, "unbound UI may be cancelled during emit, before timeout scheduling");
});

test("a live UI deadline still cancels both protocol ends exactly once", () => {
	const { gate, clock, requests, responses, warnings } = createHarness();
	gate.handleUIRequest("agent-a", { id: "ask-1", method: "input", timeout: 1_234.9 });
	const timer = clock.scheduled[0];
	assert.equal(timer.delay, 1_234);

	clock.fire(timer);
	clock.fire(timer);

	assert.equal(clock.active.size, 0);
	assert.equal(gate.hasPendingUIRequests("agent-a"), false);
	assert.equal(responses.length, 1);
	assert.equal(responses[0].payload.cancelled, true);
	assert.equal(requests.at(-1).completed, true);
	assert.equal(requests.at(-1).cancelled, true);
	assert.equal(warnings.length, 1);
	assert.equal(warnings[0].data.explicitTimeout, true);
});

test("未实现的 UI method 必须回 cancelled，不能静默丢弃（pi 侧没有默认超时）", () => {
	// 反例：pi 的 ctx.ui 有二十多个方法，RPC 模式下 PiDeck 只实现 select/confirm/input/editor。
	// 其余方法（custom 的 TUI 组件、setHeader/setFooter/addAutocompleteProvider 等）此前直接 return，
	// 而 createDialogPromise 只挂 promise、不设 deadline —— 扩展 await 一个永不 resolve 的 promise，
	// 用户看到的是「插件点了没反应」。这条断言钉住「必须回一个 response」。
	for (const method of ["progress", "custom", "setHeader"]) {
		const { gate, responses, warnings } = createHarness();
		gate.handleUIRequest("agent-a", { id: "ui-" + method, method, title: "Running..." });
		assert.equal(responses.length, 1, method + " 必须回一个 response");
		assert.equal(responses[0].payload.type, "extension_ui_response");
		assert.equal(responses[0].payload.id, "ui-" + method);
		assert.equal(responses[0].payload.cancelled, true, method + " 必须是 cancelled");
		assert.equal(warnings.length, 1, method + " 必须留一条 warn 供排查");
		assert.equal(warnings[0].data.method, method);
	}
});
