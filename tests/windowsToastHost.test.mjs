/** 宿主协议、生命周期与真实 WinRT 委托；不向用户桌面投放测试通知。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const source = "src/main/notifications/windowsToastHost.ts";
const host = loadTsCommonJs(source);
const xml = '<toast activationType="protocol" launch="pideck-dev://session/abc">\n<visual><binding template="ToastGeneric"><text>完成</text></binding></visual></toast>';

function harness(t) {
	const children = [];
	const actions = [];
	function spawn(_exe, args, options) {
		const child = Object.assign(new EventEmitter(), {
			pid: 31_000 + children.length,
			args,
			options,
			stdin: new PassThrough(),
			stdout: new PassThrough(),
			stderr: new PassThrough(),
			requests: [],
			kill() {
				this.killed = true;
			},
		});
		child.stdin.on("data", (chunk) => child.requests.push(JSON.parse(chunk.toString())));
		children.push(child);
		return child;
	}
	const mod = loadTsCommonJs(source, {
		stubs: { "node:child_process": { spawn } },
		globals: { process: { platform: "win32", versions: { electron: "43.8.7" }, pid: 42, env: {}, on() {} } },
	});
	t.after(() => mod.stopWindowsToastHost());
	let direct = false;
	mod.configureWindowsToastHost("com.ayuayue.pi-desktop-dev", () => direct);
	function send(name, allowDirect = true) {
		direct = allowDirect;
		mod.deliverSystemToast({ xml, onClick: () => actions.push("click:" + name), onFailed: () => actions.push("error:" + name), fallbackShow: () => actions.push("fallback:" + name) });
		return children.at(-1);
	}
	return { mod, send, children, actions };
}

test("宿主事件行：ready / shown / failed / activated，陌生行忽略", () => {
	assert.equal(host.parseHostEvent("ready").type, "ready");
	assert.equal(host.parseHostEvent("shown\t7").id, "7");
	const failed = host.parseHostEvent("failed\t3\tset-aumid=5");
	assert.equal(failed.type, "failed");
	assert.equal(failed.id, "3");
	assert.equal(failed.message, "set-aumid=5");
	assert.equal(host.parseHostEvent("activated\t3").type, "activated");
	assert.equal(host.parseHostEvent("System.Runtime.InteropServices.WindowsRuntime.EventRegistrationToken").type, "ignore");
});

test("Windows Electron 不按发布通道禁用宿主，Node 测试及其它平台不接管", () => {
	assert.equal(host.shouldUseWindowsToastHost({ platform: "win32", electron: "43.8.7", isDevBuild: false }), true);
	assert.equal(host.shouldUseWindowsToastHost({ platform: "win32", electron: "43.8.7", isDevBuild: true }), true);
	assert.equal(host.shouldUseWindowsToastHost({ platform: "win32" }), false);
	assert.equal(host.shouldUseWindowsToastHost({ platform: "darwin", electron: "43.8.7" }), false);
	assert.equal(host.shouldUseWindowsToastHost(), false);
});

test("Dev 快捷方式未确认时宿主保留协议；确认后复用进程，立即分发一次点击", (t) => {
	const { send, actions, children } = harness(t);
	const child = send("protocol", false);
	send("direct");
	assert.equal(child.requests.length, 0);
	child.stdout.write("rea");
	child.stdout.write("dy\r\nready\n");
	assert.equal(children.length, 1);
	assert.equal(child.options.env.PIDECK_TOAST_AUMID, "com.ayuayue.pi-desktop-dev");
	assert.equal(child.options.env.PIDECK_TOAST_PARENT, "42");
	assert.ok(child.args.includes("-MTA"));
	assert.equal(child.requests.length, 2);
	const [protocol, direct] = child.requests;
	assert.equal(protocol.direct, false);
	assert.equal(Buffer.from(protocol.xml, "base64").toString(), xml);
	assert.equal(direct.direct, true);
	assert.equal(Buffer.from(direct.xml, "base64").toString(), xml.replace(/<toast[^>]*>/, '<toast activationType="foreground">'));
	child.stdout.write("shown\t1\nactivated\t1\nshown\t2\nactiv");
	assert.deepEqual(actions, []);
	child.stdout.write("ated\t2\nactivated\t2\n");
	assert.deepEqual(actions, ["click:direct"]);
});

test("Show 返回前点击、重复回执及退出均不重弹；后续通知能重建宿主", (t) => {
	const { send, actions } = harness(t);
	const first = send("a");
	first.stdout.write("ready\nactivated\t1\nshown\t1\nactivated\t1\n");
	send("b");
	first.stdout.write("shown\t2\n");
	first.emit("exit", 1);
	const next = send("c");
	assert.notEqual(next, first);
	first.emit("error", new Error("late error"));
	first.stdout.write("ready\n");
	assert.equal(next.requests.length, 0);
	next.stdout.write("ready\nshown\t3\nactivated\t3\n");
	assert.deepEqual(actions, ["click:a", "click:c"]);
});

test("直接激活注册失败改由同一宿主发协议通知，只重试一次", (t) => {
	const { send, actions } = harness(t);
	const child = send("a");
	child.stdout.write("ready\nfailed\t1\tdelegate\n");
	assert.deepEqual(
		child.requests.map((r) => r.direct),
		[true, false],
	);
	assert.equal(Buffer.from(child.requests[1].xml, "base64").toString(), xml);
	child.stdout.write("failed\t1\tshow\n");
	assert.deepEqual(actions, ["error:a"]);
});

test("宿主启动失败仅兜底一次，不影响下一条通知", (t) => {
	const { send, actions } = harness(t);
	const first = send("a");
	first.emit("error", new Error("spawn failed"));
	first.emit("exit", 1);
	const next = send("b");
	next.stdout.write("ready\nshown\t2\nactivated\t2\n");
	assert.deepEqual(actions, ["error:a", "fallback:a", "click:b"]);
});

test("Show 超时不让主线程再次同步显示，下一条重新启动宿主", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { send, actions, mod } = harness(t);
	const first = send("slow");
	first.stdout.write("ready\n");
	t.mock.timers.tick(8_001);
	assert.deepEqual(actions, ["error:slow"]);
	assert.equal(first.killed, true);
	const next = send("new");
	assert.notEqual(next, first);
	mod.stopWindowsToastHost();
	t.mock.timers.tick(10_000);
	assert.deepEqual(actions, ["error:slow"]);
});

test("通知宿主保持常驻且仅在就绪无未决请求时暴露空闲 PID", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { mod, send, actions } = harness(t);
	assert.equal(mod.getWindowsToastHostIdlePid(), undefined);
	const first = send("a");
	assert.equal(mod.getWindowsToastHostIdlePid(), undefined, "未 ready 前不暴露 PID");
	first.stdout.write("ready\n");
	assert.equal(mod.getWindowsToastHostIdlePid(), undefined, "pending 中不暴露 PID");
	first.stdout.write("shown\t1\n");
	assert.equal(mod.getWindowsToastHostIdlePid(), first.pid);
	// 长时间空闲后仍常驻，保证通知中心旧通知的点击委托不丢失。
	t.mock.timers.tick(60 * 60_000);
	assert.equal(first.killed, undefined);
	first.stdout.write("activated\t1\n");
	assert.deepEqual(actions, ["click:a"]);
	first.emit("exit", 0);
	assert.equal(mod.getWindowsToastHostIdlePid(), undefined);
	const next = send("b");
	next.stdout.write("ready\nshown\t2\n");
	assert.equal(mod.getWindowsToastHostIdlePid(), next.pid);
	mod.stopWindowsToastHost();
	assert.equal(mod.getWindowsToastHostIdlePid(), undefined);
});

test("Windows 真脚本：解析 XML、注册并调用 WinRT 点击委托，不执行桌面 Show", { skip: process.platform !== "win32" }, () => {
	const script = host.windowsToastHostScript().replace("$notifier.Show($toast)", "if ($req.direct) { $handler.Invoke($toast, $null) }").replace("AllowSetForegroundWindow(parent);", "");
	assert.doesNotMatch(script, /\.Show\s*\(/i);
	const input = [host.encodeShowRequest("1", xml, false), host.encodeShowRequest("2", xml, true), ""].join("\n");
	const output = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-MTA", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
		env: { ...process.env, PIDECK_TOAST_AUMID: "com.ayuayue.pi-desktop-dev", PIDECK_TOAST_PARENT: String(process.pid) },
		input,
		encoding: "utf8",
		timeout: 10_000,
		windowsHide: true,
	});
	assert.deepEqual(output.trim().split(/\r?\n/), ["ready", "shown\t1", "activated\t2", "shown\t2"]);
});
