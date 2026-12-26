/**
 * Agent 桌面通知的统一出口：门控顺序、文案、点击跳转与「Ask 是否真的弹出」。
 * 用假 Notification 记录构造参数，不依赖真实系统通知。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function loadToast({ supported = true, focused = false, deliverSystemToast, hostPlatform = "win32" } = {}) {
	const shown = [];
	class FakeNotification {
		static isSupported() {
			return supported;
		}
		constructor(options) {
			this.options = options;
			this.handlers = {};
			shown.push(this);
		}
		on(event, handler) {
			this.handlers[event] = handler;
			return this;
		}
		show() {
			this.shown = true;
		}
	}
	const mod = loadTsCommonJs("src/main/notifications/agentToast.ts", {
		stubs: {
			electron: { Notification: FakeNotification },
			"./systemToastHost": {
				deliverSystemToast: deliverSystemToast ?? ((request) => request.fallbackShow()),
				isSystemToastSupported: ({ electronSupported } = {}) => (hostPlatform === "linux" ? true : electronSupported ? electronSupported() : supported),
			},
			"./alertFocusGate": { isMainWindowFocused: () => focused, shouldAlertNow: (alertOnly, isFocused) => !alertOnly || !isFocused },
			"./notificationToast": {
				buildToastXml: (input) => `xml:${input.launch}:${input.body}`,
				notificationLaunchUrl: (sessionId) => `pideck://session/${sessionId ?? ""}`,
			},
		},
	});
	return { mod, shown };
}

function makeDeps(settings, activated = []) {
	return {
		settings: () => settings,
		getWindow: () => null,
		logoUri: () => null,
		translate: (key, params = {}) => `${key}:${params.title ?? ""}:${params.question ?? ""}`,
		activate: (sessionId) => activated.push(sessionId),
		logger: { warn: () => undefined },
	};
}

test("点击通知先派发目标再唤回窗口，无会话时只唤回", () => {
	const { mod } = loadToast();
	const actions = [];
	const activate = mod.createNotificationActivation(
		({ sessionId }) => actions.push(sessionId),
		() => actions.push("reveal"),
		assert.fail,
	);
	activate("s1");
	activate();
	assert.deepEqual(actions, ["s1", "reveal", "reveal"]);
});

test("派发目标失败时仍唤回窗口", () => {
	const { mod } = loadToast();
	let reveals = 0;
	const errors = [];
	const activate = mod.createNotificationActivation(
		() => {
			throw new Error("renderer gone");
		},
		() => reveals++,
		(error) => errors.push(error.message),
	);
	activate("s1");
	assert.deepEqual(errors, ["renderer gone"]);
	assert.equal(reveals, 1);
});

test("Windows 宿主接手时不构造 Electron 备用通知，失败才按需创建", () => {
	const requests = [];
	const { mod, shown } = loadToast({ deliverSystemToast: (request) => requests.push(request) });
	const activated = [];
	const deps = makeDeps({ enableNotifications: true }, activated);
	mod.notifySessionFinished(deps, { agentId: "a", sessionId: "s", title: "T" });
	assert.equal(requests.length, 1);
	assert.equal(shown.length, 0);
	requests[0].onClick();
	assert.deepEqual(activated, ["s"]);
	mod.showAgentToast(deps, { agentId: "b", kind: "ask", sessionId: "q", body: "Q" });
	requests[1].fallbackShow();
	assert.equal(shown.length, 1);
	assert.equal(shown[0].options.toastXml, requests[1].xml);
	shown[0].handlers.click();
	assert.deepEqual(activated, ["s", "q"]);
});

test("会话完成通知：带会话深链，点击跳回该会话；show() 让出当前这一拍", async () => {
	const { mod, shown } = loadToast();
	const activated = [];
	const settings = { enableNotifications: true, askNotificationEnabled: false, alertOnlyWhenUnfocused: false };
	mod.notifySessionFinished(makeDeps(settings, activated), { agentId: "a1", title: "标题", sessionId: "s1" });
	assert.equal(shown.length, 1);
	assert.match(shown[0].options.toastXml, /pideck:\/\/session\/s1/);
	assert.equal(shown[0].shown, undefined, "show() 不得堵在构造通知的这一拍");
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(shown[0].shown, true);
	shown[0].handlers.click();
	assert.deepEqual(activated, ["s1"]);
});

test("pi 提问通知点击交由统一入口处理，不再自行抢焦点或重复发 IPC", () => {
	const actions = [];
	const requests = [];
	const { AgentManager } = loadTsCommonJs("src/main/pi/AgentManager.ts", {
		stubs: {
			electron: { Notification: { isSupported: () => true } },
			"../notifications/agentToast": {
				clampNotificationTitle: (s) => s,
				showAgentToast: (deps, input) => requests.push(() => deps.activate(input.sessionId)),
				isSystemToastSupported: () => true,
			},
		},
	});
	const win = { isDestroyed: () => false, isFocused: () => true, isMinimized: () => false, isVisible: () => true, focus: () => actions.push("focus"), webContents: { send: () => actions.push("ipc") } };
	const settings = { get: () => ({ askNotificationEnabled: true }) };
	const deps = makeDeps(settings.get(), actions);
	const manager = new AgentManager(
		() => null,
		() => win,
		settings,
		{},
		...Array(13).fill(undefined),
		() => deps,
	);
	manager.notifyAskPending("a", "s", "T", "Q");
	manager.notifyAskPending("a", "s", "T", "Q2");
	assert.equal(requests.length, 1);
	requests[0]();
	assert.deepEqual(actions, ["s"]);
});

test("会话完成通知受 enableNotifications 与「仅失焦提醒」门控", () => {
	const off = loadToast();
	off.mod.notifySessionFinished(makeDeps({ enableNotifications: false, askNotificationEnabled: true, alertOnlyWhenUnfocused: false }), { agentId: "a1", title: "T" });
	assert.equal(off.shown.length, 0);

	const focused = loadToast({ focused: true });
	focused.mod.notifySessionFinished(makeDeps({ enableNotifications: true, askNotificationEnabled: true, alertOnlyWhenUnfocused: true }), { agentId: "a1", title: "T" });
	assert.equal(focused.shown.length, 0, "窗口在前台时不打扰");

	const unsupported = loadToast({ supported: false });
	unsupported.mod.notifySessionFinished(makeDeps({ enableNotifications: true, askNotificationEnabled: true, alertOnlyWhenUnfocused: false }), { agentId: "a1", title: "T" });
	assert.equal(unsupported.shown.length, 0);
});

test("Linux 下即使 Electron isSupported 为 false（无 libnotify）也交给 D-Bus 宿主且不回退 fallbackShow", () => {
	const requests = [];
	const { mod, shown } = loadToast({
		supported: false,
		hostPlatform: "linux",
		deliverSystemToast: (request) => requests.push(request),
	});
	const activated = [];
	const settings = { enableNotifications: true, askNotificationEnabled: true, alertOnlyWhenUnfocused: false };
	mod.notifySessionFinished(makeDeps(settings, activated), { agentId: "a", title: "任务", sessionId: "s-linux" });
	assert.equal(requests.length, 1);
	assert.equal(shown.length, 0, "Linux 不得同步 new Notification");
	assert.equal(requests[0].title, "PiDeck");
	assert.ok(requests[0].body.length > 0);
	assert.equal(requests[0].actionLabel, "mainNotification.open::");
	requests[0].onClick();
	assert.deepEqual(activated, ["s-linux"]);
	assert.equal(mod.isSystemToastSupported({ platform: "linux", electronSupported: () => false }), true);
});

test("超长会话标题在进入通知文案前被截断（16K 标题不再撑大 toast）", () => {
	const { mod, shown } = loadToast();
	const settings = { enableNotifications: true, askNotificationEnabled: true, alertOnlyWhenUnfocused: false };
	mod.notifySessionFinished(makeDeps(settings), { agentId: "a1", title: "x".repeat(16000) });
	assert.equal(shown.length, 1);
	assert.ok(shown[0].options.body.length < 200, `body length ${shown[0].options.body.length}`);
	assert.match(shown[0].options.body, /…/);

	mod.notifyAskPending(makeDeps(settings), { agentId: "a1", sessionId: "s1", sessionTitle: "s".repeat(16000), question: "" });
	assert.ok(shown[1].options.body.length < 200, `ask body length ${shown[1].options.body.length}`);
});

test("完成通知在 1s 内合并，避免连续 toast 阻塞；Ask 不受限", () => {
	const { mod, shown } = loadToast();
	let now = 1000;
	const settings = { enableNotifications: true, askNotificationEnabled: true, alertOnlyWhenUnfocused: false };
	const deps = { ...makeDeps(settings), now: () => now };

	mod.notifySessionFinished(deps, { agentId: "a1", title: "T1" });
	assert.equal(shown.length, 1);
	now += 300;
	mod.notifySessionFinished(deps, { agentId: "a2", title: "T2" });
	assert.equal(shown.length, 1, "1s 内第二个完成通知被节流");
	now += 800;
	mod.notifySessionFinished(deps, { agentId: "a3", title: "T3" });
	assert.equal(shown.length, 2, "超过间隔后恢复");

	mod.notifyAskPending(deps, { agentId: "a4", sessionId: "s1", sessionTitle: "Q", question: "q" });
	assert.equal(shown.length, 3, "Ask 通知需要用户操作，不参与节流");
});

test("Ask 通知走独立开关，返回是否真的弹出（供每轮去重），问题文本截断 60 字符", () => {
	const { mod, shown } = loadToast();
	const settings = { enableNotifications: true, askNotificationEnabled: false, alertOnlyWhenUnfocused: false };
	assert.equal(mod.notifyAskPending(makeDeps(settings), { agentId: "a1", sessionId: "s1", sessionTitle: "T", question: "q" }), false, "开关关着不弹出");
	assert.equal(shown.length, 0);

	settings.askNotificationEnabled = true;
	const question = "x".repeat(80);
	assert.equal(mod.notifyAskPending(makeDeps(settings), { agentId: "a1", sessionId: "s1", sessionTitle: "T", question }), true);
	assert.equal(shown.length, 1);
	assert.match(shown[0].options.body, /x{60}…/);
	assert.doesNotMatch(shown[0].options.body, /x{61}/);

	// 没有提问内容时退回通用文案
	mod.notifyAskPending(makeDeps(settings), { agentId: "a1", sessionId: "s1", sessionTitle: "T", question: "" });
	assert.match(shown[1].options.body, /mainNotification\.askPending/);
});

test("定时任务通知：超长 body 按码点截断、透传 actionLabel，宿主失败时记 warn 日志", () => {
	const requests = [];
	const shown = [];
	class FakeNotification {
		static isSupported() {
			return true;
		}
		constructor(options) {
			this.options = options;
			shown.push(this);
		}
		on() {
			return this;
		}
		show() {
			this.shown = true;
		}
	}
	const mod = loadTsCommonJs("src/main/notifications/automationToast.ts", {
		stubs: {
			electron: { Notification: FakeNotification },
			"./alertFocusGate": { shouldAlertNow: (onlyWhenUnfocused, focused) => !onlyWhenUnfocused || !focused },
			"./agentToast": { shouldSuppressDesktopAlerts: () => false },
			"./notificationToast": {
				buildToastXml: (input) => `<toast>${input.body}</toast>`,
				notificationLaunchUrl: (sessionId) => `pideck://session/${sessionId ?? ""}`,
			},
			"./systemToastHost": {
				deliverSystemToast: (request) => requests.push(request),
				isSystemToastSupported: ({ electronSupported } = {}) => (electronSupported ? electronSupported() : true),
			},
		},
	});
	const warns = [];
	let clicked = 0;
	const huge = `失败：${"错".repeat(100_000)}`;
	mod.notifyAutomationRunFinished({
		run: { status: "failed", error: huge, sessionId: "s-auto" },
		taskName: "每日汇总",
		enabled: true,
		alertOnlyWhenUnfocused: false,
		windowFocused: false,
		logoUri: null,
		bodyFor: () => huge,
		actionLabel: "打开",
		onClick: () => {
			clicked += 1;
		},
		logger: { warn: (...args) => warns.push(args) },
	});
	assert.equal(requests.length, 1);
	assert.equal(shown.length, 0, "交给宿主时不预先构造 Electron 备用通知");
	assert.equal(requests[0].title, "PiDeck");
	assert.ok(Array.from(requests[0].body).length <= 257, `body code points=${Array.from(requests[0].body).length}`);
	assert.ok(requests[0].body.endsWith("…"));
	assert.equal(requests[0].body.includes("\uFFFD"), false, "按码点截断不得拆坏 emoji/宽字符");
	assert.ok(requests[0].xml.length < 1000, `xml length=${requests[0].xml.length}`);
	assert.equal(requests[0].actionLabel, "打开");
	requests[0].onClick();
	assert.equal(clicked, 1);
	requests[0].onFailed("linux toast host cooling down");
	assert.equal(warns.length, 1);
	assert.equal(warns[0][0], "automation");
	assert.match(String(warns[0][1]), /failed to show/i);
	assert.match(String(warns[0][2]?.error), /cooling down/);
});
