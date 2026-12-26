/**
 * Linux 通知主进程宿主与统一出口的守卫测试。
 * 全部通过运行时加载生产模块断言行为，不向真实桌面投递通知。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const SOURCE = "src/main/notifications/linuxToastHost.ts";
const mod = loadTsCommonJs(SOURCE);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 1500, label = "condition") {
	const start = Date.now();
	while (!predicate()) {
		if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
		await sleep(10);
	}
}

function makeFakeChild() {
	const child = new EventEmitter();
	child.stdin = new PassThrough();
	child.stdout = new PassThrough();
	child.stderr = new PassThrough();
	child.stdinLines = [];
	child.stdinBuf = "";
	child.stdin.on("data", (chunk) => {
		child.stdinBuf += chunk.toString("utf8");
		let nl = child.stdinBuf.indexOf("\n");
		while (nl !== -1) {
			const line = child.stdinBuf.slice(0, nl);
			child.stdinBuf = child.stdinBuf.slice(nl + 1);
			if (line) child.stdinLines.push(JSON.parse(line));
			nl = child.stdinBuf.indexOf("\n");
		}
	});
	child.kills = [];
	child.kill = (signal) => {
		child.kills.push(signal ?? "SIGTERM");
		return true;
	};
	return child;
}

function harness(options = {}) {
	const children = [];
	const spawnCalls = [];
	const spawnImpl = (command, args, opts) => {
		spawnCalls.push({ command, args, opts });
		const child = makeFakeChild();
		children.push(child);
		return child;
	};
	let now = options.now ?? 100_000;
	const hostOptions = { spawnImpl, ...(options.hostOptions ?? {}), now: () => now };
	if (options.resolveLaunch !== null) {
		hostOptions.resolveLaunch = options.resolveLaunch ?? (() => ({ command: "/usr/bin/electron", args: ["/app/resources/linux-notification-host.mjs"], env: { PATH: "/usr/bin" } }));
	}
	const host = mod.createLinuxToastHost(hostOptions);
	return {
		host,
		children,
		spawnCalls,
		advanceNow: (ms) => {
			now += ms;
		},
		setNow: (ms) => {
			now = ms;
		},
		send(input) {
			const events = { clicked: 0, failed: [], fallback: 0 };
			host.deliver({
				title: "任务完成",
				body: "会话A 已完成响应",
				actionLabel: "打开",
				...input,
				onClick: () => {
					events.clicked += 1;
					input.onClick?.();
				},
				onFailed: (reason) => events.failed.push(String(reason)),
				// 即使调用方恶意/误传 fallbackShow，Linux 宿主也绝不调用它
				fallbackShow: () => {
					events.fallback += 1;
					input.fallbackShow?.();
				},
			});
			return events;
		},
		stop() {
			host.stop();
			for (const child of children) {
				child.stdout.destroy();
				child.stdin.destroy();
				child.stderr.destroy();
			}
		},
	};
}

test("parseLinuxHostEvent：识别协议行并拒绝错误协议版本，陌生行忽略", () => {
	assert.deepEqual({ ...mod.parseLinuxHostEvent('{"type":"ready","protocolVersion":1}') }, { type: "ready" });
	assert.deepEqual({ ...mod.parseLinuxHostEvent('{"type":"ready","protocolVersion":2}') }, { type: "invalid-protocol" });
	assert.deepEqual({ ...mod.parseLinuxHostEvent('{"type":"shown","id":"7"}') }, { type: "shown", id: "7" });
	assert.deepEqual({ ...mod.parseLinuxHostEvent('{"type":"activated","id":"7"}') }, { type: "activated", id: "7" });
	assert.deepEqual({ ...mod.parseLinuxHostEvent('{"type":"closed","id":"7"}') }, { type: "closed", id: "7" });
	assert.deepEqual({ ...mod.parseLinuxHostEvent('{"type":"failed","id":"3","message":"timeout"}') }, { type: "failed", id: "3", message: "timeout" });
	assert.equal(mod.parseLinuxHostEvent('{"type":"fatal","message":"dbus-disconnected"}').type, "fatal");
	assert.equal(mod.parseLinuxHostEvent('{"type":"ready"}').type, "invalid-protocol");
	assert.equal(mod.parseLinuxHostEvent('{"type":"shown"}').type, "ignore");
	assert.equal(mod.parseLinuxHostEvent("not json").type, "ignore");
	assert.equal(mod.parseLinuxHostEvent("").type, "ignore");
});

test("接管条件与脚本路径：仅 Linux Electron 接管；dev/packaged 路径解析与 extraResources 一致", () => {
	assert.equal(mod.shouldUseLinuxToastHost({ platform: "linux", electron: "43.8.7" }), true);
	assert.equal(mod.shouldUseLinuxToastHost({ platform: "linux" }), false);
	assert.equal(mod.shouldUseLinuxToastHost({ platform: "win32", electron: "43.8.7" }), false);
	assert.equal(mod.shouldUseLinuxToastHost({ platform: "darwin", electron: "43.8.7" }), false);

	assert.equal(mod.resolveLinuxToastHostScript({ isPackaged: true, resourcesPath: "/opt/PiDeck/resources", appPath: "/app.asar" }), join("/opt/PiDeck/resources", "linux-notification-host.mjs"));
	assert.equal(mod.resolveLinuxToastHostScript({ isPackaged: false, appPath: "/repo" }), join("/repo", "resources", "linux-notification-host.mjs"));
	assert.ok(existsSync("resources/linux-notification-host.mjs"), "仓库必须带侧车脚本");
	const pkg = JSON.parse(readFileSync("package.json", "utf8"));
	const entry = pkg.build.extraResources.find((item) => item.to === "linux-notification-host.mjs");
	assert.ok(entry, "extraResources 必须打包 linux-notification-host.mjs");
	assert.equal(entry.from, "resources/linux-notification-host.mjs");
});

test("侧车 env 消毒：保留 D-Bus 会话与桌面身份、剔除注入与代理 preload，设置 ELECTRON_RUN_AS_NODE", () => {
	const env = mod.buildLinuxToastChildEnv(
		{
			DBUS_SESSION_BUS_ADDRESS: "unix:abstract=/tmp/dbus-xyz",
			XDG_RUNTIME_DIR: "/run/user/1000",
			CHROME_DESKTOP: "pideck.desktop",
			ELECTRON_RUN_AS_NODE: "0",
			ELECTRON_NO_ATTACH_CONSOLE: "1",
			NODE_OPTIONS: "--require /tmp/evil.js",
			NODE_PATH: "/tmp/evil_modules",
			GOOGLE_API_KEY: "secret",
		},
		2000,
	);
	assert.equal(env.DBUS_SESSION_BUS_ADDRESS, "unix:abstract=/tmp/dbus-xyz");
	assert.equal(env.XDG_RUNTIME_DIR, "/run/user/1000");
	assert.equal(env.CHROME_DESKTOP, "pideck.desktop");
	assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
	assert.equal(env.NODE_OPTIONS, undefined);
	assert.equal(env.NODE_PATH, undefined);
	assert.equal(env.GOOGLE_API_KEY, undefined);
	assert.equal(env.PIDECK_TOAST_NOTIFY_TIMEOUT_MS, "2000");
});

test("ready 前排队、ready 后按序发送；shown 后仅保留点击回调，重复 activated/closed 不重复触发", () => {
	const h = harness();
	try {
		const a = h.send({ body: "A" });
		const b = h.send({ body: "B" });
		assert.equal(h.children.length, 1);
		assert.equal(h.children[0].stdinLines.length, 0, "ready 前不得提前写请求");
		const child = h.children[0];
		child.stdout.write('{"type":"ready","protocolVersion":1}\n');
		assert.deepEqual(
			child.stdinLines.map((x) => x.type),
			["show", "show"],
		);
		assert.deepEqual(
			child.stdinLines.map((x) => x.body),
			["A", "B"],
		);
		assert.equal(child.stdinLines[0].actionLabel, "打开");

		child.stdout.write('{"type":"shown","id":"1"}\n{"type":"shown","id":"2"}\n');
		assert.deepEqual(a.failed, []);
		child.stdout.write('{"type":"activated","id":"1"}\n{"type":"activated","id":"1"}\n{"type":"closed","id":"1"}\n');
		assert.equal(a.clicked, 1, "点击回调最多执行一次");
		child.stdout.write('{"type":"closed","id":"2"}\n{"type":"activated","id":"2"}\n');
		assert.equal(b.clicked, 0, "closed 后清理点击回调");
	} finally {
		h.stop();
	}
});

test("侧车协议版本不匹配 / stdout 畸形超大行：杀掉侧车并对未决请求各结算一次 onFailed，绝不 fallback", () => {
	const h = harness();
	try {
		const a = h.send({ body: "a" });
		const child = h.children[0];
		child.stdout.write('{"type":"ready","protocolVersion":99}\n');
		assert.deepEqual(a.failed.length, 1);
		assert.equal(a.fallback, 0);
		assert.equal(child.kills[0], "SIGKILL");

		// 下一条重建宿主；stdout 单行超过 64 KiB 视为协议异常终止，不执行 JSON.parse 卡主线程
		const b = h.send({ body: "b" });
		const child2 = h.children[1];
		assert.notEqual(child2, child);
		child2.stdout.write("x".repeat(70 * 1024));
		assert.equal(b.failed.length, 1);
		assert.equal(b.fallback, 0);
	} finally {
		h.stop();
	}
});

test("boot 超时与请求兜底超时：各只触发一次 onFailed，下一条重建宿主，旧进程迟到 exit 不影响新宿主", async () => {
	const hBoot = harness({ hostOptions: { bootTimeoutMs: 40 } });
	try {
		const a = hBoot.send({ body: "a" });
		const first = hBoot.children[0];
		await waitFor(() => a.failed.length === 1, 1500, "boot timeout onFailed");
		assert.equal(a.failed.length, 1);
		assert.equal(a.fallback, 0);
		// 超时后旧 child 的迟到 exit 不再影响新 child
		const b = hBoot.send({ body: "b" });
		const second = hBoot.children[1];
		assert.notEqual(second, first);
		first.emit("exit", 1);
		second.stdout.write('{"type":"ready","protocolVersion":1}\n{"type":"shown","id":"2"}\n{"type":"activated","id":"2"}\n');
		assert.equal(b.failed.length, 0, "旧宿主 exit 不得误杀新宿主");
		assert.equal(b.clicked, 1);
	} finally {
		hBoot.stop();
	}

	const hReq = harness({ hostOptions: { requestTimeoutMs: 50 } });
	try {
		const a = hReq.send({ body: "slow" });
		const child = hReq.children[0];
		child.stdout.write('{"type":"ready","protocolVersion":1}\n');
		await waitFor(() => a.failed.length === 1, 1500, "request backstop onFailed");
		assert.equal(a.fallback, 0);
		await sleep(80);
		assert.equal(a.failed.length, 1, "兜底超时不重复回调");
	} finally {
		hReq.stop();
	}
});

test("单请求 failed：只回调该请求一次、不杀侧车；迟到重复 failed 忽略", () => {
	const h = harness();
	try {
		const a = h.send({ body: "a" });
		const b = h.send({ body: "b" });
		const child = h.children[0];
		child.stdout.write('{"type":"ready","protocolVersion":1}\n');
		child.stdout.write('{"type":"failed","id":"1","message":"dbus-call-timeout"}\n{"type":"failed","id":"1","message":"dbus-call-timeout"}\n');
		assert.equal(a.failed.length, 1);
		assert.equal(a.fallback, 0);
		assert.equal(child.kills.length, 0, "单次 Notify 超时不应杀侧车（侧车自行恢复）");
		child.stdout.write('{"type":"shown","id":"2"}\n{"type":"activated","id":"2"}\n');
		assert.deepEqual(b.failed, []);
		assert.equal(b.clicked, 1);
	} finally {
		h.stop();
	}
});

test("连续失败 3 次进入 30s 熔断：冷却内不 spawn、不发送、直接 onFailed 且不回退；冷却结束恢复", () => {
	const h = harness({ hostOptions: { failureThreshold: 3, cooldownMs: 30_000 } });
	try {
		for (let round = 0; round < 3; round++) {
			const ev = h.send({ body: `fail-${round}` });
			const child = h.children.at(-1);
			if (child.stdinLines.length === 0) child.stdout.write('{"type":"ready","protocolVersion":1}\n');
			const id = String(round + 1);
			child.stdout.write(`${JSON.stringify({ type: "failed", id, message: "dbus-call-timeout" })}\n`);
			assert.equal(ev.failed.length, 1);
		}
		const spawnsAfterThree = h.spawnCalls.length;
		const blocked = h.send({ body: "blocked" });
		assert.equal(h.spawnCalls.length, spawnsAfterThree, "冷却期间不得 spawn 新侧车");
		assert.equal(blocked.failed.length, 1);
		assert.match(blocked.failed[0], /cooling down/);
		assert.equal(blocked.fallback, 0);

		h.advanceNow(30_001);
		const recovered = h.send({ body: "recovered" });
		const next = h.children.at(-1);
		next.stdout.write('{"type":"ready","protocolVersion":1}\n');
		next.stdout.write(`${JSON.stringify({ type: "shown", id: next.stdinLines[0].id })}\n`);
		next.stdout.write(`${JSON.stringify({ type: "activated", id: next.stdinLines[0].id })}\n`);
		assert.deepEqual(recovered.failed, []);
		assert.equal(recovered.clicked, 1);
		assert.equal(recovered.fallback, 0);
	} finally {
		h.stop();
	}
});

test("ready 不得清零熔断计数：侧车反复 ready 后每次都兜底超时，第 3 次后仍进入冷却", async () => {
	const h = harness({ hostOptions: { failureThreshold: 3, cooldownMs: 30_000, requestTimeoutMs: 25 } });
	try {
		for (let round = 0; round < 3; round++) {
			const ev = h.send({ body: `timeout-${round}` });
			const child = h.children.at(-1);
			child.stdout.write('{"type":"ready","protocolVersion":1}\n');
			await waitFor(() => ev.failed.length === 1, 1500, `backstop timeout round ${round}`);
			assert.equal(ev.failed.length, 1);
			assert.equal(ev.fallback, 0);
		}
		const spawnsAfterThree = h.spawnCalls.length;
		const blocked = h.send({ body: "blocked" });
		assert.equal(h.spawnCalls.length, spawnsAfterThree, "ready 清零会让熔断永久失效，这里必须不再 spawn");
		assert.equal(blocked.failed.length, 1);
		assert.match(blocked.failed[0], /cooling down/);
	} finally {
		h.stop();
	}
});

test("熔断触发 killHost 时清理 clicks：新侧车收到旧通知 id 的 activated 不得触发残留回调", () => {
	const h = harness({ hostOptions: { failureThreshold: 2, cooldownMs: 30_000 } });
	try {
		const a = h.send({ body: "A" });
		const first = h.children[0];
		first.stdout.write('{"type":"ready","protocolVersion":1}\n');
		first.stdout.write('{"type":"shown","id":"1"}\n');
		assert.deepEqual(a.failed, []);

		h.send({ body: "B" });
		first.stdout.write('{"type":"failed","id":"2","message":"dbus-call-timeout"}\n');
		const c = h.send({ body: "C" });
		first.stdout.write('{"type":"failed","id":"3","message":"dbus-call-timeout"}\n');
		assert.equal(c.failed.length, 1);
		assert.equal(first.kills.length, 1, "第 2 次失败达到阈值应杀侧车熔断");

		h.advanceNow(30_001);
		const d = h.send({ body: "D" });
		const second = h.children[1];
		second.stdout.write('{"type":"ready","protocolVersion":1}\n');
		second.stdout.write('{"type":"shown","id":"4"}\n');
		second.stdout.write('{"type":"activated","id":"1"}\n');
		assert.equal(a.clicked, 0, "熔断后旧点击回调必须被清理");
		second.stdout.write('{"type":"activated","id":"4"}\n');
		assert.equal(d.clicked, 1, "新侧车的 shown 点击回调仍正常");
	} finally {
		h.stop();
	}
});

test("deliver 入口按码点截断 title/body/actionLabel，超长通知单行远低于 64 KiB 且不拆 emoji", () => {
	const h = harness();
	try {
		const ev = h.send({ title: "🎯".repeat(200), body: "x".repeat(200_000), actionLabel: "开".repeat(500) });
		const child = h.children[0];
		child.stdout.write('{"type":"ready","protocolVersion":1}\n');
		assert.equal(child.stdinLines.length, 1);
		const sent = child.stdinLines[0];
		assert.ok(Array.from(sent.title).length <= 65, `title code points=${Array.from(sent.title).length}`);
		assert.ok(Array.from(sent.body).length <= 257, `body code points=${Array.from(sent.body).length}`);
		assert.equal(Array.from(sent.actionLabel).length, 64);
		assert.ok(sent.title.endsWith("…"));
		assert.equal(sent.title.includes("\uFFFD"), false, "emoji 不得被代理对截断成替换字符");
		const rawLineBytes = Buffer.byteLength(`${JSON.stringify(sent)}\n`);
		assert.ok(rawLineBytes < 64 * 1024, `serialized show line bytes=${rawLineBytes}`);
		child.stdout.write('{"type":"shown","id":"1"}\n');
		assert.deepEqual(ev.failed, []);
	} finally {
		h.stop();
	}
});

test("宿主意外退出 / fatal：只对未 shown 的请求报 onFailed，已 shown 的不重弹不报错且清理点击回调", () => {
	const h = harness();
	try {
		const shownEv = h.send({ body: "already shown" });
		const pendingEv = h.send({ body: "pending" });
		const child = h.children[0];
		child.stdout.write('{"type":"ready","protocolVersion":1}\n');
		// shown 的 id 为第一条，pending 是第二条
		child.stdout.write(`{"type":"shown","id":"${child.stdinLines[0].id}"}\n`);
		child.stdout.write('{"type":"fatal","message":"dbus-disconnected"}\n');
		assert.deepEqual(shownEv.failed, [], "已展示通知不因宿主断开而报失败");
		assert.equal(pendingEv.failed.length, 1);
		assert.equal(pendingEv.fallback, 0);
		child.stdout.write(`{"type":"activated","id":"${child.stdinLines[0].id}"}\n`);
		assert.equal(shownEv.clicked, 0, "宿主退出后旧信号不得触发点击回调");
	} finally {
		h.stop();
	}
});

test("stop() 静默取消 pending 与点击回调，之后不再发送或弹通知", () => {
	const h = harness();
	const a = h.send({ body: "a" });
	const child = h.children[0];
	child.stdout.write('{"type":"ready","protocolVersion":1}\n');
	child.stdout.write(`{"type":"shown","id":"${child.stdinLines[0].id}"}\n`);
	const b = h.send({ body: "pending" });
	h.stop();
	assert.equal(child.kills.length, 1);
	child.stdout.write(`{"type":"activated","id":"${child.stdinLines[0].id}"}\n`);
	assert.equal(a.clicked, 0);
	assert.deepEqual(b.failed, []);
	h.send({ body: "after stop" });
	assert.equal(h.spawnCalls.length, 1, "stop 后不再拉起新宿主");
	h.stop();
});

test("脚本文件缺失：不 spawn、不调用 fallbackShow，直接走 onFailed 并纳入熔断", () => {
	const h = harness({
		resolveLaunch: null,
		hostOptions: {
			getPaths: () => ({ isPackaged: false, appPath: "/nonexistent-app" }),
			existsSyncImpl: () => false,
			failureThreshold: 3,
			cooldownMs: 30_000,
		},
	});
	try {
		const evs = [h.send({}), h.send({}), h.send({})];
		assert.equal(h.spawnCalls.length, 0, "脚本缺失时不得尝试 spawn");
		for (const ev of evs) {
			assert.equal(ev.failed.length, 1);
			assert.match(ev.failed[0], /script missing/);
			assert.equal(ev.fallback, 0);
		}
		const fourth = h.send({});
		assert.equal(fourth.failed.length, 1, "3 次失败后进入熔断");
	} finally {
		h.stop();
	}
});

test("buildDefaultLaunch：软链接 appPath 解析为真实脚本路径再 spawn（防侧车 ESM 主入口 realpath 不一致）", (t) => {
	const tmpRoot = mkdtempSync(join(process.env.TEMP || process.cwd(), "pideck-host-realpath-"));
	t.after(() => rmSync(tmpRoot, { recursive: true, force: true }));
	const realApp = join(tmpRoot, "real-app");
	mkdirSync(join(realApp, "resources"), { recursive: true });
	writeFileSync(join(realApp, "resources", "linux-notification-host.mjs"), "// host\n");
	const linkApp = join(tmpRoot, "link-app");
	symlinkSync(realApp, linkApp, process.platform === "win32" ? "junction" : undefined);
	const realScript = realpathSync(join(realApp, "resources", "linux-notification-host.mjs"));
	assert.notEqual(join(linkApp, "resources", "linux-notification-host.mjs"), realScript);

	const h = harness({
		resolveLaunch: null,
		hostOptions: {
			getPaths: () => ({ isPackaged: false, appPath: linkApp }),
		},
	});
	try {
		h.send({});
		assert.equal(h.spawnCalls.length, 1);
		assert.equal(h.spawnCalls[0].args[0], realScript, "传给子进程的 argv[1] 必须是 realpath，避免 ESM import.meta.url 与 argv[1] 软链接字符串不等");
	} finally {
		h.stop();
	}
});

test("统一出口 systemToastHost：Linux Electron 走 D-Bus 宿主且不碰 fallbackShow；Windows 保持 WinRT 宿主", () => {
	const calls = { linux: [], windows: [], stopLinux: 0, stopWindows: 0, configureLinux: 0 };
	let platform = "linux";
	const loadUnified = () =>
		loadTsCommonJs("src/main/notifications/systemToastHost.ts", {
			stubs: {
				electron: { Notification: { isSupported: () => false }, app: { isPackaged: false, getAppPath: () => "/repo" } },
				"./windowsToastHost": {
					configureWindowsToastHost: () => {},
					deliverSystemToast: (input) => calls.windows.push(input),
					stopWindowsToastHost: () => {
						calls.stopWindows += 1;
					},
				},
				"./linuxToastHost": {
					configureLinuxToastHostPaths: () => {
						calls.configureLinux += 1;
					},
					deliverLinuxToast: (input) => calls.linux.push(input),
					stopLinuxToastHost: () => {
						calls.stopLinux += 1;
					},
					shouldUseLinuxToastHost: () => platform === "linux",
				},
			},
			globals: { process: { ...process, platform: "linux", versions: { ...process.versions, electron: "43.8.7" } } },
		});
	const unified = loadUnified();
	let clicked = 0;
	let failed = 0;
	let fallback = 0;
	unified.deliverSystemToast({
		xml: "<toast/>",
		title: "完成",
		body: "正文",
		actionLabel: "打开",
		onClick: () => (clicked += 1),
		onFailed: () => (failed += 1),
		fallbackShow: () => (fallback += 1),
	});
	assert.equal(calls.linux.length, 1);
	assert.equal(calls.windows.length, 0);
	assert.equal(fallback, 0);
	assert.equal(calls.configureLinux, 1);
	calls.linux[0].onClick();
	calls.linux[0].onFailed("x");
	assert.equal(clicked, 1);
	assert.equal(failed, 1);

	platform = "win32";
	unified.deliverSystemToast({ xml: "<toast/>", onClick: () => {}, fallbackShow: () => {} });
	assert.equal(calls.windows.length, 1);
	assert.equal(calls.linux.length, 1, "Windows 不进入 Linux 宿主");

	unified.stopSystemToastHost();
	assert.equal(calls.stopLinux, 1);
	assert.equal(calls.stopWindows, 1);

	assert.equal(unified.isSystemToastSupported({ platform: "linux", electronSupported: () => false }), true);
	assert.equal(unified.isSystemToastSupported({ platform: "win32", electronSupported: () => false }), false);
	assert.equal(unified.isSystemToastSupported({ platform: "darwin", electronSupported: () => true }), true);
});

test("新增「打开」按钮文案三语齐全（zh-TW 由脚本生成）", () => {
	const { mainProcessZhCN, mainProcessEnUS } = loadTsCommonJs("src/shared/i18n/mainProcessCopy.ts");
	const { mainProcessZhTW } = loadTsCommonJs("src/shared/i18n/mainProcessCopy.zh-TW.ts");
	assert.equal(mainProcessZhCN["mainNotification.open"], "打开");
	assert.equal(mainProcessEnUS["mainNotification.open"], "Open");
	assert.ok(mainProcessZhTW["mainNotification.open"] && mainProcessZhTW["mainNotification.open"].length > 0);
});
