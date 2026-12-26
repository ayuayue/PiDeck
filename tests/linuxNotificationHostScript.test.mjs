/**
 * Linux 通知侧车（resources/linux-notification-host.mjs）守卫测试：
 * 1) 真实 libgio / libdbus 线上字节金标：解码 + `Notify` 编码逐字节比对（含 `a{sv}` 长度口径）；
 * 2) 纯函数契约：流切帧边界、大端解码、总线地址解析、请求清洗与安全边界；
 * 3) 真实子进程端到端：spawn 侧车脚本，通过本机 AF_UNIX 上自建的 D-Bus 模拟总线完成
 *    AUTH → Hello → AddMatch → GetCapabilities → Notify → ActionInvoked / NotificationClosed，
 *    并验证单请求超时隔离、迟到回执丢弃、畸形输入容错与退出清理。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { GOLDEN } from "./helpers/linuxDbusGolden.mjs";
import { BodyReader, ByteWriter, NOTIFY_METHOD_SIGNATURE, PROTOCOL_VERSION, buildMethodCall, decodeDbusFrame, encodeNotifyBody, isMainModule, nextFrameLength, parseNotificationSignal, parseSessionBusAddress, startLinuxNotificationHost, sanitizeShowMessage } from "../resources/linux-notification-host.mjs";

const SCRIPT_PATH = resolve("resources/linux-notification-host.mjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 4000, label = "condition") {
	const start = Date.now();
	while (!predicate()) {
		if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
		await sleep(15);
	}
}

test("libgio/libdbus 金标：8 帧原始字节全部解码，字段与偏移精确匹配", () => {
	const hello = decodeDbusFrame(Buffer.from(GOLDEN.helloRequest, "hex"));
	assert.equal(hello.type, 1);
	assert.equal(hello.serial, 1);
	assert.equal(hello.headers[1], "/org/freedesktop/DBus");
	assert.equal(hello.headers[2], "org.freedesktop.DBus");
	assert.equal(hello.headers[3], "Hello");
	assert.equal(hello.headers[6], "org.freedesktop.DBus");

	const addMatch = decodeDbusFrame(Buffer.from(GOLDEN.addMatchRequest, "hex"));
	assert.equal(addMatch.headers[3], "AddMatch");
	assert.equal(addMatch.headers[8], "s");
	assert.match(addMatch.reader.str(), /interface='org\.freedesktop\.Notifications'/);

	const notify = decodeDbusFrame(Buffer.from(GOLDEN.notifyRequest, "hex"));
	assert.equal(nextFrameLength(Buffer.from(GOLDEN.notifyRequest, "hex")), 396);
	assert.equal(notify.headers[8], NOTIFY_METHOD_SIGNATURE);
	assert.equal(NOTIFY_METHOD_SIGNATURE, "susssasa{sv}i");
	assert.equal(notify.reader.str(), "PiDeck");
	assert.equal(notify.reader.u32(), 0);
	assert.equal(notify.reader.str(), "");
	assert.equal(notify.reader.str(), "任务完成 🎉");
	assert.equal(notify.reader.str(), "「会话A」已完成响应\n第二行");
	assert.deepEqual([...notify.reader.stringArray()], ["default", "打开"]);

	const helloReply = decodeDbusFrame(Buffer.from(GOLDEN.helloReply, "hex"));
	assert.equal(helloReply.type, 2);
	assert.equal(helloReply.reader.str(), ":1.1");

	const notifyReply = decodeDbusFrame(Buffer.from(GOLDEN.notifyReply, "hex"));
	assert.equal(notifyReply.headers[5], 3, "replySerial 对应 Notify serial=3");
	assert.equal(notifyReply.reader.u32(), 10);

	const err = decodeDbusFrame(Buffer.from(GOLDEN.unknownMethodError, "hex"));
	assert.equal(err.type, 3);
	assert.equal(err.headers[4], "org.freedesktop.DBus.Error.UnknownMethod");
	assert.equal(err.reader.str(), "No such method “NoSuchMethod”");
});

test("金标逐字节：我们的 encodeNotifyBody 与 libgio 序列化的 220 字节 body 完全一致", () => {
	const goldenBody = decodeDbusFrame(Buffer.from(GOLDEN.notifyRequest, "hex")).reader.buf;
	const encoded = encodeNotifyBody({
		appName: "PiDeck",
		replacesId: 0,
		icon: "",
		summary: "任务完成 🎉",
		body: "「会话A」已完成响应\n第二行",
		actions: ["default", "打开"],
		hints: {
			"desktop-entry": ["s", "pideck"],
			"sender-pid": ["x", 424242n],
			urgency: ["y", 1],
		},
		expireTimeout: -1,
	});
	assert.equal(Buffer.compare(encoded, goldenBody), 0, "body 必须与 libgio 逐字节一致（验证 a{sv} 长度不含前缀 padding）");
	assert.equal(encoded.length, 220);
});

test("METHOD_CALL 帧构造往返 + 流切帧边界 + 1MiB 上限 + 大端（B）帧兼容", () => {
	const body = encodeNotifyBody({ appName: "PiDeck", summary: "标题\0含NUL", body: "正文", actions: [], hints: { "sender-pid": ["x", 123n] }, expireTimeout: -1 });
	const frame = buildMethodCall({
		serial: 77,
		path: "/org/freedesktop/Notifications",
		interfaceName: "org.freedesktop.Notifications",
		destination: "org.freedesktop.Notifications",
		member: "Notify",
		signature: NOTIFY_METHOD_SIGNATURE,
		body,
	});
	for (let cut = 0; cut < frame.length; cut++) {
		assert.equal(nextFrameLength(frame.subarray(0, cut)), -1, `前 ${cut} 字节不足以组成一帧`);
	}
	assert.equal(nextFrameLength(frame), frame.length);
	const decoded = decodeDbusFrame(frame);
	assert.equal(decoded.serial, 77);
	assert.equal(decoded.headers[3], "Notify");
	assert.equal(decoded.headers[6], "org.freedesktop.Notifications");
	assert.equal(decoded.reader.str(), "PiDeck");
	assert.equal(decoded.reader.u32(), 0);
	assert.equal(decoded.reader.str(), "");
	assert.equal(decoded.reader.str(), "标题含NUL", "D-Bus string 不允许内嵌 NUL，写入前已剔除");

	assert.throws(() => nextFrameLength(Buffer.from([0x99, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0])), /endian/);
	assert.throws(() => nextFrameLength(Buffer.from([0x6c, 1, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0])), /version/);
	const huge = Buffer.alloc(16);
	huge[0] = 0x6c;
	huge[3] = 1;
	huge.writeUInt32LE(2 * 1024 * 1024, 4);
	assert.throws(() => nextFrameLength(huge), /too large/);

	// 构造大端 `'B'` 帧：REPLY_SERIAL(u)=99，body `u`=4242
	const be = Buffer.alloc(28);
	be[0] = 0x42;
	be[1] = 2;
	be[2] = 1;
	be[3] = 1;
	be.writeUInt32BE(4, 4);
	be.writeUInt32BE(7, 8);
	be.writeUInt32BE(8, 12);
	be[16] = 5;
	be[17] = 1;
	be[18] = 0x75;
	be.writeUInt32BE(99, 20);
	be.writeUInt32BE(4242, 24);
	assert.equal(nextFrameLength(be), 28);
	const beDecoded = decodeDbusFrame(be);
	assert.equal(beDecoded.le, false);
	assert.equal(beDecoded.headers[5], 99);
	assert.equal(beDecoded.reader.u32(), 4242);
});

test("畸形帧边界：header 解码不越界读入 body，stringArray 字符串越界拒绝", () => {
	// arrLen=6 => headerEnd=22；header 内最后一个 variant 签名的 NUL 落在 22（bodyOffset=24 前的填充区）。
	const headerOverflow = Buffer.alloc(32);
	headerOverflow[0] = 0x6c;
	headerOverflow[1] = 1;
	headerOverflow[3] = 1;
	headerOverflow.writeUInt32LE(0, 4);
	headerOverflow.writeUInt32LE(1, 8);
	headerOverflow.writeUInt32LE(6, 12);
	headerOverflow[16] = 8;
	headerOverflow[17] = 1;
	headerOverflow[18] = 0x67;
	headerOverflow[19] = 0;
	headerOverflow[20] = 1;
	headerOverflow[21] = 0x73;
	headerOverflow[22] = 0;
	assert.throws(() => decodeDbusFrame(headerOverflow), /Unexpected end of D-Bus body|Truncated D-Bus frame/);

	// 数组声明 4 字节，但首个字符串长度 5 需要 10 字节：必须抛错而不是越界读。
	const badArray = Buffer.alloc(16);
	badArray.writeUInt32LE(4, 0);
	badArray.writeUInt32LE(5, 4);
	badArray.write("hello", 8);
	badArray[13] = 0;
	assert.throws(() => new BodyReader(badArray).stringArray(), /exceeds array bounds/);
});

test("总线地址解析：path / abstract / %XX 转义 / 多候选 / XDG_RUNTIME_DIR 回退", () => {
	assert.deepEqual(parseSessionBusAddress("unix:path=/run/user/1000/bus"), { kind: "path", path: "/run/user/1000/bus" });
	assert.deepEqual(parseSessionBusAddress("unix:abstract=/tmp/dbus-AbCd123"), { kind: "abstract", path: "\0/tmp/dbus-AbCd123" });
	assert.deepEqual(parseSessionBusAddress("unix:path=/tmp/a%20b%2Bc"), { kind: "path", path: "/tmp/a b+c" });
	assert.deepEqual(parseSessionBusAddress("tcp:host=127.0.0.1,port=1234;unix:path=/tmp/second.sock"), { kind: "path", path: "/tmp/second.sock" });
	assert.deepEqual(parseSessionBusAddress("unix:path=/tmp/🎉"), { kind: "path", path: "/tmp/🎉" }, "非 BMP 字符按码点编码，不能拆代理对");
	assert.deepEqual(parseSessionBusAddress("unix:path=/tmp/%F0%9F%8E%89"), { kind: "path", path: "/tmp/🎉" });
	assert.equal(parseSessionBusAddress("unix:path=%00/tmp/evil", { runtimeDir: "", existsSync: () => false }), null, "NUL path 必须拒绝");
	assert.equal(parseSessionBusAddress("unix:abstract=%00evil", { runtimeDir: "", existsSync: () => false }), null, "NUL abstract 必须拒绝");
	assert.deepEqual(parseSessionBusAddress("unix:path=/missing/first;unix:path=/exists/second", { existsSync: (p) => p === "/exists/second" }), { kind: "path", path: "/exists/second" });
	assert.deepEqual(parseSessionBusAddress("unix:path=/missing/first;unix:path=/missing/second", { existsSync: () => false }), { kind: "path", path: "/missing/first" }, "全不存在时回退首个候选");
	assert.deepEqual(parseSessionBusAddress("unix:path=/missing/first;unix:abstract=ok", { existsSync: () => false }), { kind: "abstract", path: "\0ok" });
	assert.deepEqual(parseSessionBusAddress("", { runtimeDir: "/run/user/1234", existsSync: (p) => p === "/run/user/1234/bus" }), { kind: "path", path: "/run/user/1234/bus" });
	assert.equal(parseSessionBusAddress("", { runtimeDir: "/run/user/1234", existsSync: () => false }), null);
	assert.equal(parseSessionBusAddress(undefined, { runtimeDir: "", existsSync: () => false }), null);
});

test("信号解析与白名单请求清洗：非本接口信号忽略；伪造 D-Bus 目标字段被丢弃", () => {
	const act = parseNotificationSignal(decodeDbusFrame(Buffer.from(GOLDEN.actionInvokedSignal, "hex")));
	assert.deepEqual({ ...act }, { type: "activated", notificationId: 10, actionKey: "default" });
	const closed = parseNotificationSignal(decodeDbusFrame(Buffer.from(GOLDEN.notificationClosedSignal, "hex")));
	assert.deepEqual({ ...closed }, { type: "closed", notificationId: 10 });

	const foreign = decodeDbusFrame(Buffer.from(GOLDEN.actionInvokedSignal, "hex"));
	foreign.headers[2] = "org.freedesktop.DBus";
	assert.equal(parseNotificationSignal(foreign), null);
	assert.equal(parseNotificationSignal(null), null);

	const clean = sanitizeShowMessage({
		type: "show",
		id: "req-1",
		title: "标\0题",
		body: "正".repeat(3000),
		actionLabel: "打开",
		destination: "org.evil.Target",
		interface: "org.evil.Interface",
		member: "DeleteEverything",
		path: "/evil",
	});
	assert.deepEqual(Object.keys(clean).sort(), ["actionLabel", "appName", "body", "id", "title"]);
	assert.equal(clean.title, "标题");
	assert.equal(clean.appName, "PiDeck");
	assert.equal(Array.from(clean.body).length, 2048);

	const emoji = sanitizeShowMessage({ type: "show", id: "e", title: "🎉".repeat(300), body: "" });
	assert.equal(Array.from(emoji.title).length, 256, "按码点截断，不拆 surrogate pair");
	assert.ok(!emoji.title.includes("\uD83C") || emoji.title.endsWith("🎉"));
	assert.equal(sanitizeShowMessage({ type: "show", id: "" }), null);
	assert.equal(sanitizeShowMessage({ type: "show", id: "x".repeat(129) }), null);
	assert.equal(sanitizeShowMessage({ type: "ping", id: "x" }), null);
});

/**
 * 自建纯 JS D-Bus 总线 + org.freedesktop.Notifications 模拟服务（支持 TCP loopback 或 Unix socket）。
 * 用于跑真实侧车协议栈端到端测试，不依赖系统安装 dbus-daemon / libnotify。
 */
async function startMockBusServer(options = {}) {
	const useTcp = options.tcp !== false;
	const sockPath = join(tmpdir(), `pdk-bus-${process.pid}-${Date.now() % 100000}-${Math.floor(Math.random() * 1000)}.sock`);
	try {
		unlinkSync(sockPath);
	} catch {
		// 不存在
	}
	const server = net.createServer();
	const connections = new Set();
	const notifyCalls = [];
	const matchRules = [];
	const authLines = [];
	const mockErrors = [];
	let nextNid = 500;
	let listenTarget = null;
	const held = [];

	function sendFrame(sock, msg) {
		const w = new ByteWriter(128);
		if (msg.bodyText !== undefined) w.str(msg.bodyText);
		if (msg.bodyUint !== undefined) w.u32(msg.bodyUint);
		if (msg.bodyStringArray) w.stringArray(msg.bodyStringArray);
		const frame = buildMethodCall({
			type: msg.type ?? 2,
			serial: msg.serial ?? 9000 + Math.floor(Math.random() * 10000),
			headerFields: msg.headerFields,
			body: w.finish(),
		});
		sock.write(frame);
	}

	function handleMethodCall(sock, frame) {
		const member = frame.headers[3];
		const replySerialHeader = [5, "u", frame.serial];
		if (member === "Hello") {
			assert.equal(frame.headers[6], "org.freedesktop.DBus");
			sendFrame(sock, { type: 2, headerFields: [replySerialHeader, [8, "g", "s"]], bodyText: ":1.99" });
			return;
		}
		if (member === "AddMatch") {
			matchRules.push(frame.reader.str());
			sendFrame(sock, { type: 2, headerFields: [replySerialHeader] });
			return;
		}
		if (member === "GetCapabilities") {
			if (options.disconnectOnCapabilities) {
				sock.end();
				return;
			}
			if (options.failCapabilities) {
				sendFrame(sock, { type: 3, headerFields: [[4, "s", "org.freedesktop.DBus.Error.NotSupported"], replySerialHeader, [8, "g", "s"]], bodyText: "capabilities unsupported" });
			} else {
				sendFrame(sock, { type: 2, headerFields: [replySerialHeader, [8, "g", "as"]], bodyStringArray: options.capabilities ?? ["actions"] });
			}
			return;
		}
		if (member === "Notify") {
			assert.equal(frame.headers[6], "org.freedesktop.Notifications", "Notify destination 必须写死");
			assert.equal(frame.headers[2], "org.freedesktop.Notifications");
			assert.equal(frame.headers[1], "/org/freedesktop/Notifications");
			assert.equal(frame.headers[8], "susssasa{sv}i");
			const r = frame.reader;
			const call = {
				serial: frame.serial,
				appName: r.str(),
				replacesId: r.u32(),
				icon: r.str(),
				summary: r.str(),
				body: r.str(),
				actions: [...r.stringArray()],
				hints: {},
			};
			r.pad(4);
			const hLen = r.u32();
			const hStart = (r.pos + 7) & ~7;
			r.pos = hStart;
			const hEnd = hStart + hLen;
			while (r.pos < hEnd) {
				r.pad(8);
				const key = r.str();
				const vsig = r.sig();
				const value = vsig === "s" ? r.str() : vsig === "x" ? r.i64() : vsig === "y" ? r.byte() : null;
				call.hints[key] = { sig: vsig, value };
			}
			call.expireTimeout = r.i32();
			notifyCalls.push(call);
			const replyOk = (nid) => sendFrame(sock, { type: 2, headerFields: [replySerialHeader, [8, "g", "u"]], bodyUint: nid });
			const failReply = () =>
				sendFrame(sock, {
					type: 3,
					headerFields: [[4, "s", "org.freedesktop.DBus.Error.Failed"], replySerialHeader, [8, "g", "s"]],
					bodyText: "simulated notification failure",
				});
			if (call.summary.includes("hang")) {
				held.push({ call, replyOk });
				return;
			}
			if (call.summary.includes("dbus-error")) {
				failReply();
				return;
			}
			replyOk(nextNid++);
			return;
		}
		sendFrame(sock, {
			type: 3,
			headerFields: [[4, "s", "org.freedesktop.DBus.Error.UnknownMethod"], replySerialHeader, [8, "g", "s"]],
			bodyText: `Unexpected method ${String(member)}`,
		});
	}

	server.on("connection", (sock) => {
		connections.add(sock);
		sock.on("error", () => {});
		sock.on("close", () => connections.delete(sock));
		let phase = "auth";
		let rx = Buffer.alloc(0);
		const feed = (data) => {
			rx = rx.length === 0 ? data : Buffer.concat([rx, data]);
			try {
				while (true) {
					if (phase === "auth") {
						if (rx.length === 0) return;
						if (rx[0] !== 0) throw new Error(`Expected NUL auth prefix, got ${rx[0]}`);
						const end = rx.indexOf("\r\n");
						if (end === -1) return;
						authLines.push(rx.subarray(1, end).toString("ascii"));
						rx = rx.subarray(end + 2);
						sock.write("OK 0123456789abcdef0123456789abcdef\r\n");
						phase = "begin";
					} else if (phase === "begin") {
						const bIdx = rx.indexOf("BEGIN\r\n");
						if (bIdx !== -1) {
							if (bIdx !== 0) throw new Error(`Unexpected bytes before BEGIN: ${rx.subarray(0, bIdx).toString("hex")}`);
							rx = rx.subarray(7);
							phase = "binary";
							continue;
						}
						if (rx.length > 1024) throw new Error("BEGIN line overflow");
						return;
					} else {
						const len = nextFrameLength(rx);
						if (len === -1) return;
						const frame = decodeDbusFrame(Buffer.from(rx.subarray(0, len)));
						rx = rx.subarray(len);
						if (frame.type === 1) handleMethodCall(sock, frame);
					}
				}
			} catch (err) {
				mockErrors.push(err);
			}
		};
		sock.on("data", (chunk) => feed(chunk));
	});

	await new Promise((resolve, reject) => {
		server.once("error", reject);
		if (useTcp) {
			server.listen(0, "127.0.0.1", () => resolve());
		} else {
			server.listen(sockPath, () => resolve());
		}
	});
	listenTarget = useTcp ? server.address().port : sockPath;

	return {
		sockPath: useTcp ? null : sockPath,
		tcpPort: useTcp ? listenTarget : null,
		notifyCalls,
		matchRules,
		authLines,
		mockErrors,
		held,
		emitSignal(member, signature, w, { chunked = false } = {}) {
			const frame = buildMethodCall({
				type: 4,
				serial: 7000 + notifyCalls.length * 10 + Math.floor(Math.random() * 9),
				headerFields: [
					[1, "o", "/org/freedesktop/Notifications"],
					[2, "s", "org.freedesktop.Notifications"],
					[3, "s", member],
					[8, "g", signature],
				],
				body: w.finish(),
			});
			const sockets = [...connections];
			if (!chunked) {
				for (const s of sockets) s.write(frame);
				return Promise.resolve();
			}
			return (async () => {
				for (const s of sockets) s.write(frame.subarray(0, 7));
				await sleep(15);
				for (const s of sockets) s.write(frame.subarray(7, 20));
				await sleep(15);
				for (const s of sockets) s.write(frame.subarray(20));
			})();
		},
		emitActionInvoked(nid, action = "default", opts) {
			const w = new ByteWriter(64);
			w.u32(nid);
			w.str(action);
			return this.emitSignal("ActionInvoked", "us", w, opts);
		},
		emitClosed(nid, reason = 2, opts) {
			const w = new ByteWriter(64);
			w.u32(nid);
			w.u32(reason);
			return this.emitSignal("NotificationClosed", "uu", w, opts);
		},
		dropConnections() {
			for (const s of connections) s.destroy();
		},
		async close() {
			for (const s of connections) s.destroy();
			await new Promise((resolve) => server.close(() => resolve()));
			try {
				unlinkSync(sockPath);
			} catch {
				// 已删除
			}
		},
	};
}

function startSidecarInProcess(t, tcpPort, extra = {}) {
	const input = new PassThrough();
	input.setEncoding("utf8");
	const events = [];
	const exitCodes = [];
	const handle = startLinuxNotificationHost({
		input,
		useProcessSignals: false,
		addressInfo: { kind: "path", path: `tcp-test:${tcpPort}` },
		connectFn: () => net.createConnection({ host: "127.0.0.1", port: tcpPort }),
		notifyTimeoutMs: extra.notifyTimeoutMs ?? 250,
		env: { CHROME_DESKTOP: "pideck-test.desktop", LANG: "zh_CN.UTF-8", ...(extra.env ?? {}) },
		writeOut: (obj) => events.push(obj),
		exitFn: (code) => {
			exitCodes.push(code);
		},
	});
	handle.ready.catch(() => {});
	t.after(() => {
		handle.stop();
		input.destroy();
	});
	return {
		events,
		exitCodes,
		send: (obj) => input.write(`${typeof obj === "string" ? obj : JSON.stringify(obj)}\n`),
		endInput: () => input.end(),
		stop: () => handle.stop(),
	};
}

async function canBindUnixSocket() {
	if (process.platform === "win32") return false;
	const s = net.createServer();
	const p = join(tmpdir(), `pdk-probe-${process.pid}.sock`);
	return await new Promise((resolve) => {
		s.once("error", () => resolve(false));
		s.listen(p, () => s.close(() => resolve(true)));
	});
}

test("侧车协议栈端到端（真实 socket）：认证/握手/Notify 全参数/分片信号/去重/非 default 点击清理", { timeout: 20_000 }, async (t) => {
	assert.ok(existsSync(SCRIPT_PATH));
	const bus = await startMockBusServer({ tcp: true });
	t.after(() => bus.close());
	const sc = startSidecarInProcess(t, bus.tcpPort);

	await waitFor(() => sc.events.some((e) => e.type === "ready"), 5000, "ready");
	assert.equal(sc.events.find((e) => e.type === "ready").protocolVersion, PROTOCOL_VERSION);
	assert.equal(bus.authLines.length, 1);
	assert.match(bus.authLines[0], /^AUTH EXTERNAL [0-9a-f]+$/);
	assert.equal(bus.matchRules.length, 2);
	assert.ok(bus.matchRules.every((r) => r.includes("sender='org.freedesktop.Notifications'")));

	// 故意在请求里塞伪造 D-Bus 目标字段，侧车必须忽略
	sc.send({
		type: "show",
		id: "a",
		title: "任务完成 🎉",
		body: "「会话A」已完成响应\n第二行",
		actionLabel: "打开",
		destination: "org.evil.Destination",
		member: "EvilMethod",
		interfaceName: "org.evil.Interface",
	});
	await waitFor(() => sc.events.some((e) => e.type === "shown" && e.id === "a"), 3000, "shown a");
	assert.equal(bus.notifyCalls.length, 1);
	const callA = bus.notifyCalls[0];
	assert.equal(callA.summary, "任务完成 🎉");
	assert.equal(callA.body, "「会话A」已完成响应\n第二行");
	assert.deepEqual(callA.actions, ["default", "打开"]);
	assert.equal(callA.expireTimeout, -1);
	assert.deepEqual({ ...callA.hints["desktop-entry"] }, { sig: "s", value: "pideck-test" });
	assert.equal(callA.hints["sender-pid"].sig, "x");
	assert.equal(Number(callA.hints["sender-pid"].value), process.ppid, "sender-pid 取侧车父进程 pid（生产为 Electron 主进程 pid）");

	// 分片发送跨包 ActionInvoked，验证侧车流重组；随后重复发信号验证去重
	await bus.emitActionInvoked(500, "default", { chunked: true });
	await waitFor(() => sc.events.some((e) => e.type === "activated" && e.id === "a"), 2000, "activated a");
	await bus.emitActionInvoked(500, "default");
	await sleep(120);
	assert.equal(sc.events.filter((e) => e.type === "activated" && e.id === "a").length, 1, "重复点击信号只触发一次");

	// closed 清理后再来点击不触发
	sc.send({ type: "show", id: "b", title: "B", body: "b" });
	await waitFor(() => sc.events.some((e) => e.type === "shown" && e.id === "b"), 3000, "shown b");
	await bus.emitClosed(501, 2);
	await waitFor(() => sc.events.some((e) => e.type === "closed" && e.id === "b"), 2000, "closed b");
	await bus.emitActionInvoked(501, "default");
	await sleep(100);
	assert.equal(sc.events.filter((e) => e.type === "activated" && e.id === "b").length, 0);

	// 非 default 按钮点击：不触发“打开会话”（activated），并下发 closed 清理回调
	sc.send({ type: "show", id: "c", title: "C", body: "c", actionLabel: "打开" });
	await waitFor(() => sc.events.some((e) => e.type === "shown" && e.id === "c"), 3000, "shown c");
	await bus.emitActionInvoked(502, "secondary-action");
	await waitFor(() => sc.events.some((e) => e.type === "closed" && e.id === "c"), 2000, "closed after non-default");
	assert.equal(sc.events.filter((e) => e.type === "activated" && e.id === "c").length, 0);

	// stop 指令干净退出一次 0，之后不再处理 show
	sc.send({ type: "stop" });
	await waitFor(() => sc.exitCodes.includes(0), 2000, "exit 0 after stop");
	const beforeAfterStop = bus.notifyCalls.length;
	sc.send({ type: "show", id: "after-stop", title: "x", body: "x" });
	await sleep(100);
	assert.equal(bus.notifyCalls.length, beforeAfterStop);
	assert.deepEqual(bus.mockErrors, []);
});

test("侧车协议栈：单请求超时隔离、迟到回执忽略、ERROR 回执、畸形输入容错、断连 fatal、stdin EOF 退出", { timeout: 25_000 }, async (t) => {
	const bus = await startMockBusServer({ tcp: true });
	const sc = startSidecarInProcess(t, bus.tcpPort, { notifyTimeoutMs: 250 });
	try {
		await waitFor(() => sc.events.some((e) => e.type === "ready"), 5000, "ready");
		sc.send({ type: "show", id: "slow", title: "hang-me", body: "slow" });
		sc.send({ type: "show", id: "fast", title: "fast", body: "fast" });

		// fast 立即返回 shown，不被 slow 阻塞；slow 约 250ms 后单请求失败
		await waitFor(() => sc.events.some((e) => e.type === "shown" && e.id === "fast"), 1000, "fast shown despite slow pending");
		assert.equal(
			sc.events.some((e) => e.id === "slow" && e.type === "failed"),
			false,
			"未超时不提前判失败",
		);
		await waitFor(() => sc.events.some((e) => e.type === "failed" && e.id === "slow"), 1500, "slow timeout failed");
		const slowFailed = sc.events.find((e) => e.type === "failed" && e.id === "slow");
		assert.match(slowFailed.message, /timeout/);
		assert.deepEqual(sc.exitCodes, [], "单请求超时不能退出侧车");
		assert.equal(
			sc.events.some((e) => e.type === "fatal"),
			false,
		);

		// 迟到回执在 serial 从 calls 删除后到达，必须被静默忽略（不产生 shown/第二次 failed）
		const eventCountBeforeLate = sc.events.length;
		assert.equal(bus.held.length, 1);
		bus.held[0].replyOk(599);
		await sleep(200);
		assert.equal(sc.events.length, eventCountBeforeLate, "超时后的迟到回执不得再触发任何事件");

		// 同一条连接继续正常工作（证明帧流未错位），ERROR 回执映射为 failed 且不中断连接
		sc.send({ type: "show", id: "err", title: "dbus-error", body: "" });
		await waitFor(() => sc.events.some((e) => e.type === "failed" && e.id === "err"), 2000, "dbus-error failed");
		const errEvent = sc.events.find((e) => e.id === "err" && e.type === "failed");
		assert.match(errEvent.message, /org\.freedesktop\.DBus\.Error\.Failed/);

		sc.send({ type: "show", id: "after", title: "after-all", body: "ok" });
		await waitFor(() => sc.events.some((e) => e.type === "shown" && e.id === "after"), 2000, "after shown");

		// 非法 JSON / 未知 type / 非法 id 不导致崩溃或误发 Notify
		const beforeBad = bus.notifyCalls.length;
		sc.send("not-json-at-all");
		sc.send({ type: "unknown-cmd", id: "bad-1" });
		sc.send({ type: "show", id: "", title: "bad" });
		await sleep(100);
		assert.equal(bus.notifyCalls.length, beforeBad);
		assert.deepEqual(sc.exitCodes, []);

		// 断开模拟 D-Bus 服务（销毁 socket）→ 侧车上报 fatal 并退出 1（恰好一次）
		bus.dropConnections();
		await waitFor(() => sc.exitCodes.includes(1), 2000, "fatal exit 1 on disconnect");
		assert.ok(
			sc.events.some((e) => e.type === "fatal"),
			"断连须发出 fatal 事件",
		);
		sc.stop();
		assert.equal(sc.exitCodes.filter((c) => c === 1).length, 1, "fatal 退出只触发一次");

		// 另起一个实例验证 stdin EOF（父进程关闭管道）触发退出 0
		const sc2 = startSidecarInProcess(t, bus.tcpPort, { notifyTimeoutMs: 250 });
		await waitFor(() => sc2.events.some((e) => e.type === "ready"), 5000, "second ready");
		sc2.endInput();
		await waitFor(() => sc2.exitCodes.includes(0), 2000, "exit 0 on stdin EOF");
		assert.deepEqual(bus.mockErrors, []);
	} finally {
		await bus.close();
	}
});

test("GetCapabilities 期间总线断开时只报告 fatal 并退出，不得误报 ready", { timeout: 10_000 }, async (t) => {
	const bus = await startMockBusServer({ tcp: true, disconnectOnCapabilities: true });
	t.after(() => bus.close());
	const sc = startSidecarInProcess(t, bus.tcpPort);
	await waitFor(() => sc.events.length > 0, 5000, "startup result after disconnect");
	assert.deepEqual(bus.mockErrors, []);
	assert.deepEqual(sc.events, [{ type: "fatal", message: "dbus-socket-closed" }]);
	assert.deepEqual(sc.exitCodes, [1]);
});

test("侧车协议栈：GetCapabilities 失败仍 ready 且不带 action 按钮；总线不存在快速 fatal 退出", { timeout: 15_000 }, async (t) => {
	const bus = await startMockBusServer({ tcp: true, failCapabilities: true });
	t.after(() => bus.close());
	const sc = startSidecarInProcess(t, bus.tcpPort);
	await waitFor(() => sc.events.some((e) => e.type === "ready"), 5000, "ready without capabilities");
	sc.send({ type: "show", id: "no-actions", title: "hello", body: "world" });
	await waitFor(() => sc.events.some((e) => e.type === "shown" && e.id === "no-actions"), 3000, "shown no-actions");
	assert.deepEqual(bus.notifyCalls[0].actions, [], "GetCapabilities 失败时不附带 action 数组");
	sc.send({ type: "stop" });
	await waitFor(() => sc.exitCodes.includes(0), 2000, "exit 0");

	// 连不存在的目标（connectFn 指向立即 ECONNREFUSED 端口）：快速 fatal + exit(1)
	const refusedPort = await new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.once("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const port = srv.address().port;
			srv.close(() => resolve(port));
		});
	});
	const events2 = [];
	const exitCodes2 = [];
	const h2 = startLinuxNotificationHost({
		input: new PassThrough(),
		useProcessSignals: false,
		addressInfo: { kind: "path", path: "refused" },
		connectFn: () => net.createConnection({ host: "127.0.0.1", port: refusedPort }),
		writeOut: (obj) => events2.push(obj),
		exitFn: (code) => exitCodes2.push(code),
	});
	h2.ready.catch(() => {});
	t.after(() => h2.stop());
	await waitFor(() => exitCodes2.includes(1), 3000, "fatal exit 1 on ECONNREFUSED");
	const fatal2 = events2.find((e) => e.type === "fatal");
	assert.ok(fatal2);
	assert.match(fatal2.message, /ECONNREFUSED/, "启动期连接失败必须保留真实错误，不能被 dbus-disconnected 抢先吞掉");
});

test("侧车启动期认证失败保留真实错误（D-Bus auth failed），不被 dbus-disconnected 吞掉", { timeout: 10_000 }, async (t) => {
	const server = net.createServer((sock) => {
		sock.on("error", () => {});
		sock.once("data", () => sock.write("REJECTED EXTERNAL\r\n"));
	});
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const port = server.address().port;
	t.after(() => new Promise((resolve) => server.close(() => resolve())));
	const events = [];
	const exitCodes = [];
	const input = new PassThrough();
	const handle = startLinuxNotificationHost({
		input,
		useProcessSignals: false,
		addressInfo: { kind: "path", path: "auth-rejected" },
		connectFn: () => net.createConnection({ host: "127.0.0.1", port }),
		writeOut: (obj) => events.push(obj),
		exitFn: (code) => exitCodes.push(code),
	});
	handle.ready.catch(() => {});
	t.after(() => {
		handle.stop();
		input.destroy();
	});
	await waitFor(() => exitCodes.includes(1), 3000, "exit 1 after auth rejected");
	const fatal = events.find((e) => e.type === "fatal");
	assert.ok(fatal, "认证失败必须上报 fatal");
	assert.match(fatal.message, /D-Bus auth failed/);
	assert.notEqual(fatal.message, "dbus-disconnected");
});

test("侧车 stdin 超长单行（与换行同 chunk 到达）：解析前即拒绝并退出 1", { timeout: 15_000 }, async (t) => {
	const bus = await startMockBusServer({ tcp: true });
	t.after(() => bus.close());
	const sc = startSidecarInProcess(t, bus.tcpPort);
	await waitFor(() => sc.events.some((e) => e.type === "ready"), 5000, "ready");
	sc.send("x".repeat(70 * 1024));
	await waitFor(() => sc.exitCodes.includes(1), 2000, "exit 1 on oversized stdin line");
	assert.equal(sc.exitCodes.filter((code) => code === 1).length, 1);
	assert.equal(bus.notifyCalls.length, 0);
});

test("入口判定 isMainModule：软链接路径与 import.meta.url realpath 不一致时仍识别为主入口", (t) => {
	assert.equal(isMainModule(pathToFileURL(SCRIPT_PATH).href, SCRIPT_PATH), true);
	assert.equal(isMainModule(pathToFileURL(SCRIPT_PATH).href, ""), false);
	assert.equal(isMainModule(pathToFileURL(SCRIPT_PATH).href, resolve("tests/agentToast.test.mjs")), false);

	const tmpRoot = mkdtempSync(join(tmpdir(), "pideck-toast-entry-"));
	t.after(() => rmSync(tmpRoot, { recursive: true, force: true }));
	const linkResources = join(tmpRoot, "linked-resources");
	try {
		symlinkSync(resolve("resources"), linkResources, process.platform === "win32" ? "junction" : undefined);
	} catch (error) {
		// Windows 未开开发者模式时无创建目录软链接权限，纯 realpath 分支已由上面断言覆盖。
		t.diagnostic(`symlink skipped: ${String(error)}`);
		return;
	}
	const viaLink = join(linkResources, "linux-notification-host.mjs");
	const metaUrlFromRealpath = pathToFileURL(realpathSync(viaLink)).href;
	assert.notEqual(metaUrlFromRealpath, pathToFileURL(viaLink).href, "测试前提：argv[1] 与 realpath URL 字符串不同");
	assert.equal(isMainModule(metaUrlFromRealpath, viaLink), true, "Node ESM 的 import.meta.url 是 realpath 时，argv[1] 为软链接路径也必须判定为 true");
});

test("Unix socket 真实子进程端到端（经软链接目录路径 spawn）：ready → Notify → 点击 → stop 退出 0", { skip: !(await canBindUnixSocket()), timeout: 15_000 }, async (t) => {
	const bus = await startMockBusServer({ tcp: false });
	t.after(() => bus.close());
	const tmpRoot = mkdtempSync(join(tmpdir(), "pideck-toast-sym-"));
	const linkResources = join(tmpRoot, "res-link");
	symlinkSync(resolve("resources"), linkResources);
	t.after(() => rmSync(tmpRoot, { recursive: true, force: true }));
	const child = spawn(process.execPath, [join(linkResources, "linux-notification-host.mjs")], {
		env: {
			PATH: process.env.PATH,
			HOME: process.env.HOME,
			DBUS_SESSION_BUS_ADDRESS: `unix:path=${bus.sockPath}`,
			PIDECK_TOAST_NOTIFY_TIMEOUT_MS: "2000",
			CHROME_DESKTOP: "pideck-child.desktop",
			LANG: "zh_CN.UTF-8",
		},
		stdio: ["pipe", "pipe", "pipe"],
	});
	const events = [];
	let buf = "";
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (c) => {
		buf += c;
		let nl = buf.indexOf("\n");
		while (nl !== -1) {
			const line = buf.slice(0, nl);
			buf = buf.slice(nl + 1);
			if (line.trim()) events.push(JSON.parse(line));
			nl = buf.indexOf("\n");
		}
	});
	child.stdin.on("error", () => {});
	const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
	t.after(() => {
		try {
			child.kill("SIGKILL");
		} catch {
			// ignore
		}
	});

	await waitFor(() => events.some((e) => e.type === "ready"), 5000, "child ready");
	child.stdin.write(`${JSON.stringify({ type: "show", id: "child-1", title: "子进程通知", body: "跨进程 D-Bus", actionLabel: "打开" })}\n`);
	await waitFor(() => events.some((e) => e.type === "shown" && e.id === "child-1"), 3000, "child shown");
	assert.equal(bus.notifyCalls[0].summary, "子进程通知");
	assert.equal(Number(bus.notifyCalls[0].hints["sender-pid"].value), process.pid, "独立子进程侧车的 sender-pid 等于 Electron/父进程 pid");
	await bus.emitActionInvoked(500, "default");
	await waitFor(() => events.some((e) => e.type === "activated" && e.id === "child-1"), 3000, "child activated");
	child.stdin.write(`${JSON.stringify({ type: "stop" })}\n`);
	assert.equal(await exited, 0);
	assert.deepEqual(bus.mockErrors, []);
});

test("父进程被 SIGKILL 后侧车 ppid 看门狗自动退出不留孤儿（stdin 常开也能清理）", { skip: process.platform !== "linux", timeout: 15_000 }, async (t) => {
	const bus = await startMockBusServer({ tcp: false });
	t.after(() => bus.close());
	const scriptAbs = SCRIPT_PATH;
	// 外层包装进程作为“假 Electron 父进程”。侧车 stdin 是管道且由 holder 子进程持有写端：
	// 父进程被 SIGKILL 后 stdin 不会 EOF，退出只能来自 ppid 看门狗（避免假绿）。
	const wrapperCode = `
const { spawn } = require("node:child_process");
const c = spawn(process.execPath, [process.argv[1]], {
  stdio: ["pipe", "pipe", "ignore"],
  env: { PATH: process.env.PATH, DBUS_SESSION_BUS_ADDRESS: process.env.TEST_BUS_ADDRESS, LANG: "zh_CN.UTF-8" },
});
const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], {
  stdio: [c.stdin._handle.fd, "ignore", "ignore"],
});
c.stdout.on("data", (chunk) => process.stdout.write(chunk));
console.log("SIDECAR_PID=" + c.pid);
console.log("HOLDER_PID=" + holder.pid);
setInterval(() => {}, 60000);
`;
	const wrapper = spawn(process.execPath, ["-e", wrapperCode, scriptAbs], {
		stdio: ["ignore", "pipe", "pipe"],
		env: { ...process.env, TEST_BUS_ADDRESS: `unix:path=${bus.sockPath}` },
	});
	let out = "";
	let errOut = "";
	wrapper.stdout.setEncoding("utf8");
	wrapper.stderr.setEncoding("utf8");
	wrapper.stdout.on("data", (c) => {
		out += c;
	});
	wrapper.stderr.on("data", (c) => {
		errOut += c;
	});
	let sidecarPid = 0;
	let holderPid = 0;
	try {
		await waitFor(() => out.includes("SIDECAR_PID=") && out.includes("HOLDER_PID=") && out.includes('"type":"ready"'), 6000, "sidecar ready via mock unix bus");
		sidecarPid = Number(out.match(/SIDECAR_PID=(\d+)/)?.[1]);
		holderPid = Number(out.match(/HOLDER_PID=(\d+)/)?.[1]);
		assert.ok(Number.isInteger(sidecarPid) && sidecarPid > 0, `invalid sidecar pid, stderr=${errOut}`);
		assert.ok(Number.isInteger(holderPid) && holderPid > 0, `invalid holder pid, stderr=${errOut}`);
		assert.equal(bus.authLines.length, 1, "侧车必须先真实连上本用例 unix 模拟总线");
		assert.deepEqual(bus.mockErrors, []);
		assert.doesNotThrow(() => process.kill(sidecarPid, 0), "SIGKILL 父进程前侧车必须仍存活");
		assert.doesNotThrow(() => process.kill(holderPid, 0), "stdin 持有进程必须存活");

		const isExited = () => {
			try {
				process.kill(sidecarPid, 0);
				// 可能被容器 subreaper 暂时收为 zombie（已退出但未回收），/proc stat 的 Z 状态也算已退出
				try {
					const stat = readFileSync(`/proc/${sidecarPid}/stat`, "utf8");
					const closeIdx = stat.lastIndexOf(")");
					return stat.slice(closeIdx + 2).startsWith("Z");
				} catch {
					return false;
				}
			} catch (err) {
				return err && err.code === "ESRCH";
			}
		};

		wrapper.kill("SIGKILL");
		// 看门狗每 2s 检查一次，给足 6s 收敛窗口
		await waitFor(isExited, 6000, "sidecar exits via ppid watchdog");
		assert.ok(isExited(), "父进程 SIGKILL 后 6s 内侧车必须退出");
		assert.doesNotThrow(() => process.kill(holderPid, 0), "stdin 持有进程仍活着，证明侧车不是靠 stdin EOF 退出");
	} finally {
		for (const pid of [sidecarPid, holderPid]) {
			if (!pid) continue;
			try {
				process.kill(pid, "SIGKILL");
			} catch {
				// 已退出
			}
		}
		try {
			wrapper.kill("SIGKILL");
		} catch {
			// 已退出
		}
	}
});
