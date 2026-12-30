import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 测试态桌面提醒静默（用户反馈「疯狂弹 Mock Agent 已完成响应」）。
 *
 * 原因：e2e 夹具拉起的是真实 Electron 进程，`Notification.show()` 直接上开发者桌面；
 * mock 后端每一轮都以 `agent_settled` 收尾，一次 15 轮的用例连发 15 条
 * 「Mock Agent 已完成响应」，关掉一条下一秒又弹一条。
 */

const notifications = new Set();
class FakeNotification {
	constructor(options) {
		notifications.add(options);
	}
	on() {}
	show() {
		this.shown = true;
	}
	static isSupported() {
		return true;
	}
}

const { showAgentToast, shouldSuppressDesktopAlerts } = loadTsCommonJs("src/main/notifications/agentToast.ts", {
	stubs: {
		electron: { Notification: FakeNotification },
		"../utils/appBrand": { APP_DISPLAY_NAME: "PiDeck" },
		"../utils/deepLinkScheme": { APP_DEEP_LINK_SCHEME: "pideck" },
		"./alertFocusGate": { isMainWindowFocused: () => false, shouldAlertNow: () => true },
	},
});

function makeDeps() {
	return {
		settings: () => ({ enableNotifications: true, askNotificationEnabled: true, alertOnlyWhenUnfocused: false }),
		getWindow: () => null,
		logoUri: () => null,
		translate: (key) => key,
		activate: () => {},
		now: () => 1_000_000,
	};
}

it("测试态（PIDECK_E2E=1）不构造任何系统通知", () => {
	const previous = process.env.PIDECK_E2E;
	process.env.PIDECK_E2E = "1";
	try {
		assert.equal(shouldSuppressDesktopAlerts(), true);
		const before = notifications.size;
		showAgentToast(makeDeps(), { agentId: "a", kind: "done", body: "Mock Agent 已完成响应" });
		showAgentToast(makeDeps(), { agentId: "a", kind: "ask", body: "Mock Agent 想确认", sessionId: "s" });
		assert.equal(notifications.size, before, "E2E 里桌面通知必须一条都不发");
	} finally {
		if (previous === undefined) delete process.env.PIDECK_E2E;
		else process.env.PIDECK_E2E = previous;
	}
});

it("非测试态照常弹（用户态行为不变）", () => {
	const previous = process.env.PIDECK_E2E;
	delete process.env.PIDECK_E2E;
	try {
		assert.equal(shouldSuppressDesktopAlerts(), false);
		const before = notifications.size;
		showAgentToast(makeDeps(), { agentId: "a", kind: "ask", body: "Mock Agent 想确认", sessionId: "s" });
		assert.equal(notifications.size, before + 1);
	} finally {
		if (previous !== undefined) process.env.PIDECK_E2E = previous;
	}
});

it("声音提醒与定时任务通知走同一道门禁", () => {
	const sound = readFileSync("src/main/sounds/SoundAlertService.ts", "utf8");
	assert.match(sound, /if \(shouldSuppressDesktopAlerts\(\)\) return;/);
	const automation = readFileSync("src/main/notifications/automationToast.ts", "utf8");
	assert.match(automation, /if \(shouldSuppressDesktopAlerts\(\)\) return;/);
	const automationWiring = readFileSync("src/main/startup/automationWiring.ts", "utf8");
	assert.match(automationWiring, /notifyAutomationRunFinished\(/);
});

it("e2e 夹具默认关掉系统通知（双保险 + 设置页断言看到明确状态）", () => {
	const fixture = readFileSync("e2e/mock-pi-fixture.ts", "utf8");
	assert.match(fixture, /enableNotifications: false/);
	assert.match(fixture, /askNotificationEnabled: false/);
});
