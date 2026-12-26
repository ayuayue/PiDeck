#!/usr/bin/env node
/**
 * Linux 系统通知侧车（protocolVersion: 1）。
 *
 * 为什么存在：Electron 在 Linux 的 `Notification.show()` 走 libnotify，同步等待会话总线
 * `org.freedesktop.Notifications` 的 `Notify` 返回（GDBus 默认超时 25s），通知守护进程慢 3.5s
 * 主进程 UI 线程就冻结 3.5s。本进程用 `ELECTRON_RUN_AS_NODE=1` 以纯 Node 运行，直接用 `node:net`
 * 异步连接会话 D-Bus 并自包含线协议编解码，不依赖 libnotify / gdbus / notify-send，也不 spawn 子进程。
 *
 * 安全边界：stdin 只接受 `{ type: "show", id, title, body, actionLabel }` 与 `{ type: "stop" }`；
 * D-Bus 目标/路径/接口/方法名全部写死（业务方法仅 `org.freedesktop.Notifications.Notify`，
 * 总线管理仅 `org.freedesktop.DBus` 的 `Hello`/`AddMatch`/`GetCapabilities`），绝不透传调用方的
 * D-Bus 目标或方法名，避免被当成通用 D-Bus 桥。stdout 只输出 NDJSON 协议事件，不写日志。
 */
import net from "node:net";
import { existsSync, realpathSync } from "node:fs";
import { posix as pathPosix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PROTOCOL_VERSION = 1;
/** freedesktop Notification `Notify(s,u,s,s,s,as,a{sv},i)` 8 个参数的类型签名。 */
export const NOTIFY_METHOD_SIGNATURE = ["s", "u", "s", "s", "s", "as", "a{sv}", "i"].join("");

const MESSAGE_TYPE_METHOD_CALL = 1;
const MESSAGE_TYPE_METHOD_RETURN = 2;
const MESSAGE_TYPE_ERROR = 3;
const MESSAGE_TYPE_SIGNAL = 4;

const HEADER_PATH = 1;
const HEADER_INTERFACE = 2;
const HEADER_MEMBER = 3;
const HEADER_ERROR_NAME = 4;
const HEADER_REPLY_SERIAL = 5;
const HEADER_DESTINATION = 6;
const HEADER_SENDER = 7;
const HEADER_SIGNATURE = 8;

const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_STDIN_BUFFER_CHARS = 64 * 1024;
const MAX_NOTIFY_TIMEOUT_MS = 30_000;
const DEFAULT_NOTIFY_TIMEOUT_MS = 2_000;
const DEFAULT_BOOT_TIMEOUT_MS = 4_000;
const MAX_LIVE_NOTIFICATIONS = 128;

const BUS_DESTINATION = "org.freedesktop.DBus";
const BUS_PATH = "/org/freedesktop/DBus";
const BUS_INTERFACE = "org.freedesktop.DBus";
const NOTIFY_DESTINATION = "org.freedesktop.Notifications";
const NOTIFY_PATH = "/org/freedesktop/Notifications";
const NOTIFY_INTERFACE = "org.freedesktop.Notifications";

function align(value, alignment) {
	return (value + alignment - 1) & ~(alignment - 1);
}

function cleanText(value, maxCodePoints) {
	const text = String(value ?? "").replace(/\0/g, "");
	const chars = Array.from(text);
	return chars.length > maxCodePoints ? chars.slice(0, maxCodePoints).join("") : text;
}

function shortMessage(error) {
	return String(error?.message ?? error ?? "unknown error").replace(/[\r\n]+/g, " ").slice(0, 200);
}

export class ByteWriter {
	constructor(size = 512) {
		this.buf = Buffer.alloc(Math.max(size, 64));
		this.pos = 0;
	}

	ensure(extra) {
		if (this.pos + extra <= this.buf.length) return;
		let size = this.buf.length * 2;
		while (size < this.pos + extra) size *= 2;
		const next = Buffer.alloc(size);
		this.buf.copy(next, 0, 0, this.pos);
		this.buf = next;
	}

	pad(alignment) {
		const next = align(this.pos, alignment);
		this.ensure(next - this.pos);
		this.buf.fill(0, this.pos, next);
		this.pos = next;
	}

	u8(value) {
		this.ensure(1);
		this.buf[this.pos] = value & 0xff;
		this.pos += 1;
	}

	u32(value) {
		this.pad(4);
		this.ensure(4);
		this.buf.writeUInt32LE(value >>> 0, this.pos);
		this.pos += 4;
	}

	i32(value) {
		this.pad(4);
		this.ensure(4);
		this.buf.writeInt32LE(Number(value) | 0, this.pos);
		this.pos += 4;
	}

	i64(value) {
		this.pad(8);
		this.ensure(8);
		this.buf.writeBigInt64LE(BigInt(value), this.pos);
		this.pos += 8;
	}

	str(value) {
		const bytes = Buffer.from(String(value).replace(/\0/g, ""), "utf8");
		this.pad(4);
		this.ensure(bytes.length + 5);
		this.buf.writeUInt32LE(bytes.length, this.pos);
		this.pos += 4;
		bytes.copy(this.buf, this.pos);
		this.pos += bytes.length;
		this.buf[this.pos] = 0;
		this.pos += 1;
	}

	sig(value) {
		const text = String(value);
		if (text.length > 255) throw new Error("D-Bus signature too long");
		this.ensure(text.length + 2);
		this.buf[this.pos] = text.length;
		this.pos += 1;
		this.buf.write(text, this.pos, "ascii");
		this.pos += text.length;
		this.buf[this.pos] = 0;
		this.pos += 1;
	}

	variant(sigType, value) {
		this.sig(sigType);
		switch (sigType) {
			case "s":
			case "o":
				this.str(value);
				return;
			case "g":
				this.sig(value);
				return;
			case "u":
				this.u32(value);
				return;
			case "i":
				this.i32(value);
				return;
			case "x":
			case "t":
				this.i64(value);
				return;
			case "y":
				this.u8(value);
				return;
			case "b":
				this.u32(value ? 1 : 0);
				return;
			default:
				throw new Error(`Unsupported hint variant type: ${sigType}`);
		}
	}

	stringArray(items) {
		this.pad(4);
		const lenPos = this.pos;
		this.pos += 4;
		const dataStart = align(this.pos, 4);
		this.pad(4);
		for (const item of items) this.str(item);
		this.buf.writeUInt32LE(this.pos - dataStart, lenPos);
	}

	hintsDict(hints) {
		const entries = Array.isArray(hints) ? hints : Object.entries(hints);
		// a{sv} 在 GVariant normal form 中按键名字典序排列，固定排序保证输出可重入、可对照金标。
		const sorted = [...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
		this.pad(4);
		const lenPos = this.pos;
		this.pos += 4;
		// 数组长度不含长度字段到首个 8 字节对齐 dict-entry 之间的填充（已由 libgio 抓包金标确认）。
		const dataStart = align(this.pos, 8);
		this.pad(8);
		for (const [key, entry] of sorted) {
			this.pad(8);
			this.str(key);
			this.variant(entry[0], entry[1]);
		}
		this.buf.writeUInt32LE(this.pos - dataStart, lenPos);
	}

	finish() {
		return Buffer.from(this.buf.subarray(0, this.pos));
	}
}

/** 读取消息体（body 起点天然 8 字节对齐，独立从 0 偏移读取即可）。 */
export class BodyReader {
	constructor(buf, le = true) {
		this.buf = buf;
		this.pos = 0;
		this.le = le;
	}

	ensure(n) {
		if (this.pos + n > this.buf.length) throw new Error("Unexpected end of D-Bus body");
	}

	pad(alignment) {
		this.pos = align(this.pos, alignment);
		this.ensure(0);
	}

	u32() {
		this.pad(4);
		this.ensure(4);
		const v = this.le ? this.buf.readUInt32LE(this.pos) : this.buf.readUInt32BE(this.pos);
		this.pos += 4;
		return v;
	}

	i32() {
		this.pad(4);
		this.ensure(4);
		const v = this.le ? this.buf.readInt32LE(this.pos) : this.buf.readInt32BE(this.pos);
		this.pos += 4;
		return v;
	}

	i64() {
		this.pad(8);
		this.ensure(8);
		const v = this.le ? this.buf.readBigInt64LE(this.pos) : this.buf.readBigInt64BE(this.pos);
		this.pos += 8;
		return v;
	}

	byte() {
		this.ensure(1);
		const v = this.buf[this.pos];
		this.pos += 1;
		return v;
	}

	str() {
		this.pad(4);
		const n = this.u32();
		this.ensure(n + 1);
		const s = this.buf.toString("utf8", this.pos, this.pos + n);
		this.pos += n + 1;
		return s;
	}

	sig() {
		const n = this.byte();
		this.ensure(n + 1);
		const s = this.buf.toString("ascii", this.pos, this.pos + n);
		this.pos += n + 1;
		return s;
	}

	stringArray() {
		this.pad(4);
		const byteLen = this.u32();
		const dataStart = align(this.pos, 4);
		this.pos = dataStart;
		const end = dataStart + byteLen;
		if (end > this.buf.length) throw new Error("D-Bus array exceeds body");
		const items = [];
		while (this.pos < end) {
			items.push(this.str());
			// 防止畸形数组长度让最后一个字符串越界读到后面的 body/下一字段。
			if (this.pos > end) throw new Error("D-Bus string exceeds array bounds");
		}
		return items;
	}
}

function readVariantValue(reader, sigType) {
	switch (sigType) {
		case "s":
		case "o":
			return reader.str();
		case "g":
			return reader.sig();
		case "u":
			return reader.u32();
		case "i":
			return reader.i32();
		case "x":
		case "t":
			return reader.i64();
		case "y":
			return reader.byte();
		case "b":
			return reader.u32() !== 0;
		default:
			throw new Error(`Unsupported header variant type: ${sigType}`);
	}
}

/** 计算流中下一帧总字节数：不足一帧返回 -1；头损坏或超 1 MiB 抛错。 */
export function nextFrameLength(buffer) {
	if (buffer.length < 16) return -1;
	const magic = buffer[0];
	if (magic !== 0x6c && magic !== 0x42) throw new Error("Invalid D-Bus endian byte");
	if (buffer[3] !== 1) throw new Error("Unsupported D-Bus protocol version");
	const le = magic === 0x6c;
	const bodyLen = le ? buffer.readUInt32LE(4) : buffer.readUInt32BE(4);
	const arrLen = le ? buffer.readUInt32LE(12) : buffer.readUInt32BE(12);
	if (bodyLen > MAX_FRAME_BYTES || arrLen > MAX_FRAME_BYTES) throw new Error("D-Bus frame too large");
	const total = align(16 + arrLen, 8) + bodyLen;
	if (total > MAX_FRAME_BYTES) throw new Error("D-Bus frame too large");
	return buffer.length >= total ? total : -1;
}

/** 解码完整一帧（调用方先用 nextFrameLength 切出恰好一帧的 Buffer）。 */
export function decodeDbusFrame(frame) {
	if (frame.length < 16 || (frame[0] !== 0x6c && frame[0] !== 0x42)) throw new Error("Invalid D-Bus frame");
	const le = frame[0] === 0x6c;
	const readU32At = (offset) => (le ? frame.readUInt32LE(offset) : frame.readUInt32BE(offset));
	const bodyLen = readU32At(4);
	const serial = readU32At(8);
	const arrLen = readU32At(12);
	const headerEnd = 16 + arrLen;
	const bodyOffset = align(headerEnd, 8);
	if (headerEnd > frame.length || bodyOffset + bodyLen > frame.length) throw new Error("Truncated D-Bus frame");

	// 头字段解码严格限制在 headerEnd 内，畸形 arrLen 不能越界读入 body 或对齐填充。
	const reader = new BodyReader(frame.subarray(0, headerEnd), le);
	reader.pos = 16;
	const headers = {};
	while (reader.pos < headerEnd) {
		reader.pad(8);
		if (reader.pos >= headerEnd) break;
		const code = reader.byte();
		const sigType = reader.sig();
		headers[code] = readVariantValue(reader, sigType);
	}

	return {
		endian: frame[0],
		le,
		type: frame[1],
		flags: frame[2],
		version: frame[3],
		serial,
		headers,
		bodyOffset,
		bodyLength: bodyLen,
		reader: new BodyReader(frame.subarray(bodyOffset, bodyOffset + bodyLen), le),
	};
}

/**
 * 构造 METHOD_CALL 帧（只写小端 `'l'`，读侧同时兼容大端 `'B'`）。
 * headerFields 传 `[[code, sigType, value], ...]`，默认按字段码升序排序保证输出确定。
 */
export function buildMethodCall({ type = MESSAGE_TYPE_METHOD_CALL, serial, destination, path, interfaceName, member, signature = "", body = Buffer.alloc(0), headerFields, flags = 0 }) {
	const fields = headerFields
		? [...headerFields].sort((a, b) => a[0] - b[0])
		: [
				[path !== undefined && path !== "", HEADER_PATH, "o", path],
				[interfaceName !== undefined && interfaceName !== "", HEADER_INTERFACE, "s", interfaceName],
				[member !== undefined && member !== "", HEADER_MEMBER, "s", member],
				[destination !== undefined && destination !== "", HEADER_DESTINATION, "s", destination],
				[signature !== "", HEADER_SIGNATURE, "g", signature],
			]
				.filter((entry) => entry[0])
				.map((entry) => [entry[1], entry[2], entry[3]]);

	const w = new ByteWriter(512);
	w.buf[0] = 0x6c;
	w.buf[1] = type & 0xff;
	w.buf[2] = flags & 0xff;
	w.buf[3] = 1;
	w.buf.writeUInt32LE(serial >>> 0, 8);
	w.pos = 16;
	for (const [code, sigType, value] of fields) {
		w.pad(8);
		w.u8(code);
		w.variant(sigType, value);
	}
	const arrLen = w.pos - 16;
	w.buf.writeUInt32LE(arrLen, 12);
	w.pad(8);
	w.ensure(body.length);
	body.copy(w.buf, w.pos);
	w.pos += body.length;
	w.buf.writeUInt32LE(body.length, 4);
	return w.finish();
}

/** 编码 `Notify` 方法体，参数键：appName / replacesId / icon / summary / body / actions / hints / expireTimeout。 */
export function encodeNotifyBody(params) {
	const w = new ByteWriter(512);
	w.str(params.appName ?? "PiDeck");
	w.u32(params.replacesId ?? 0);
	w.str(params.icon ?? "");
	w.str(params.summary ?? "");
	w.str(params.body ?? "");
	w.stringArray(Array.isArray(params.actions) ? params.actions : []);
	w.hintsDict(params.hints ?? {});
	w.i32(params.expireTimeout ?? -1);
	return w.finish();
}

/** 解析 `unix:path=...` / `unix:abstract=...`（支持 `%XX` 转义与 `;` 分隔多候选），回退 `$XDG_RUNTIME_DIR/bus`。 */
export function parseSessionBusAddress(addressEnv, options = {}) {
	const fileExists = options.existsSync ?? existsSync;
	const decodeValue = (raw) => {
		const bytes = [];
		for (let i = 0; i < raw.length; ) {
			if (raw[i] === "%" && /^[0-9A-Fa-f]{2}$/.test(raw.slice(i + 1, i + 3))) {
				bytes.push(Number.parseInt(raw.slice(i + 1, i + 3), 16));
				i += 3;
				continue;
			}
			// 按码点遍历，避免把非 BMP 字符（emoji 等）拆成代理对编码成替换字符。
			const ch = String.fromCodePoint(raw.codePointAt(i));
			for (const b of Buffer.from(ch, "utf8")) bytes.push(b);
			i += ch.length;
		}
		return Buffer.from(bytes).toString("utf8");
	};

	const unixCandidates = [];
	for (const candidate of String(addressEnv ?? "").split(";")) {
		const trimmed = candidate.trim();
		if (!trimmed.startsWith("unix:")) continue;
		const params = {};
		for (const part of trimmed.slice(5).split(",")) {
			const eq = part.indexOf("=");
			if (eq <= 0) continue;
			params[part.slice(0, eq)] = decodeValue(part.slice(eq + 1));
		}
		if (params.path !== undefined) {
			// 拒绝 NUL：unix:path=%00/... 在 Node/libuv 下会变成 Linux abstract socket 前缀。
			if (!params.path || params.path.includes("\0")) continue;
			unixCandidates.push({ kind: "path", path: params.path });
		} else if (params.abstract !== undefined) {
			if (!params.abstract || params.abstract.includes("\0")) continue;
			unixCandidates.push({ kind: "abstract", path: `\0${params.abstract}` });
		}
	}
	if (unixCandidates.length === 1) return unixCandidates[0];
	if (unixCandidates.length > 1) {
		// 多候选时优先选实际存在的 unix path（abstract 无法用 stat 检测，按可用处理），都不存在回退首个。
		const usable = unixCandidates.find((candidate) => candidate.kind === "abstract" || fileExists(candidate.path));
		return usable ?? unixCandidates[0];
	}

	const getuid = options.getuid ?? (typeof process.getuid === "function" ? () => process.getuid() : undefined);
	const runtimeDir = options.runtimeDir ?? process.env.XDG_RUNTIME_DIR ?? (getuid ? `/run/user/${getuid()}` : "");
	if (runtimeDir) {
		const fallback = pathPosix.join(runtimeDir, "bus");
		if (fileExists(fallback)) return { kind: "path", path: fallback };
	}
	return null;
}

/** 从 D-Bus SIGNAL 帧提取 freedesktop 通知的激活/关闭事件，非本接口信号或畸形帧返回 null。 */
export function parseNotificationSignal(decoded) {
	if (!decoded || decoded.type !== MESSAGE_TYPE_SIGNAL) return null;
	if (decoded.headers[HEADER_INTERFACE] !== NOTIFY_INTERFACE) return null;
	const member = decoded.headers[HEADER_MEMBER];
	try {
		if (member === "ActionInvoked") {
			return { type: "activated", notificationId: decoded.reader.u32(), actionKey: decoded.reader.str() };
		}
		if (member === "NotificationClosed") {
			const notificationId = decoded.reader.u32();
			return { type: "closed", notificationId };
		}
	} catch {
		return null;
	}
	return null;
}

/** 校验并清洗主进程下发的 NDJSON 请求；额外字段（如伪造 D-Bus 目标/方法）一律丢弃。 */
export function sanitizeShowMessage(msg) {
	if (!msg || typeof msg !== "object" || msg.type !== "show") return null;
	if (typeof msg.id !== "string" || msg.id.length === 0 || msg.id.length > 128) return null;
	return {
		id: msg.id,
		title: cleanText(msg.title, 256),
		body: cleanText(msg.body, 2048),
		actionLabel: cleanText(msg.actionLabel, 64),
		appName: cleanText(msg.appName, 64) || "PiDeck",
	};
}

function resolveTimeout(raw, fallback, min = 50) {
	const n = Number(raw);
	return Number.isFinite(n) && n >= min && n <= MAX_NOTIFY_TIMEOUT_MS ? Math.floor(n) : fallback;
}

class DbusClient {
	constructor(options) {
		this.addressInfo = options.addressInfo;
		this.uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : 1000);
		this.connectFn = options.connectFn ?? ((path) => net.createConnection({ path }));
		this.onSignal = options.onSignal ?? (() => {});
		this.onDisconnect = options.onDisconnect ?? (() => {});
		this.sock = null;
		this.rx = Buffer.alloc(0);
		this.phase = "idle"; // idle | auth | bus | closed
		this.authBuf = "";
		this.nextSerial = 1;
		this.calls = new Map();
		this.bootReject = null;
		this.closed = false;
		this.closedError = null;
	}

	start(bootTimeoutMs) {
		this.readyAfterAuth = new Promise((resolve, reject) => {
			let settled = false;
			const fail = (err) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				reject(err);
			};
			const timer = setTimeout(() => fail(new Error("dbus-boot-timeout")), bootTimeoutMs);
			this.bootResolve = () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve();
			};
			this.bootReject = fail;
			try {
				const sock = this.connectFn(this.addressInfo.path);
				this.sock = sock;
				sock.setNoDelay?.(true);
				sock.on("error", (err) => this.handleSocketError(err));
				sock.on("close", () => this.handleSocketError(new Error("dbus-socket-closed")));
				sock.on("connect", () => {
					this.phase = "auth";
					const uidHex = Buffer.from(String(this.uid), "utf8").toString("hex");
					sock.write(Buffer.concat([Buffer.from([0]), Buffer.from(`AUTH EXTERNAL ${uidHex}\r\n`, "ascii")]));
				});
				sock.on("data", (chunk) => {
					try {
						this.onData(chunk);
					} catch (err) {
						this.handleSocketError(err);
					}
				});
			} catch (err) {
				fail(err);
			}
		});
		return this.readyAfterAuth;
	}

	async handshake() {
		await this.readyAfterAuth;
		const hello = await this.call({ destination: BUS_DESTINATION, path: BUS_PATH, interfaceName: BUS_INTERFACE, member: "Hello", timeoutMs: 4_000 });
		const uniqueName = hello.reader.str();
		if (!uniqueName.startsWith(":")) throw new Error("Invalid D-Bus unique name from Hello");
		const rules = [
			`type='signal',sender='${NOTIFY_DESTINATION}',interface='${NOTIFY_INTERFACE}',member='ActionInvoked'`,
			`type='signal',sender='${NOTIFY_DESTINATION}',interface='${NOTIFY_INTERFACE}',member='NotificationClosed'`,
		];
		await Promise.all(rules.map((rule) => this.call({ destination: BUS_DESTINATION, path: BUS_PATH, interfaceName: BUS_INTERFACE, member: "AddMatch", signature: "s", body: encodeSingleStringBody(rule), timeoutMs: 4_000 })));
		let supportsActions = false;
		try {
			const caps = await this.call({ destination: NOTIFY_DESTINATION, path: NOTIFY_PATH, interfaceName: NOTIFY_INTERFACE, member: "GetCapabilities", timeoutMs: 2_000 });
			supportsActions = caps.reader.stringArray().includes("actions");
		} catch {
			// 部分桌面不支持 GetCapabilities 或超时时只禁用 action 按钮，不影响文本通知。
			supportsActions = false;
		}
		return { uniqueName, supportsActions };
	}

	onData(chunk) {
		if (this.closed) return;
		if (this.phase === "auth") {
			this.authBuf += chunk.toString("utf8");
			let nl;
			while (this.phase === "auth" && (nl = this.authBuf.indexOf("\r\n")) !== -1) {
				const line = this.authBuf.slice(0, nl);
				this.authBuf = this.authBuf.slice(nl + 2);
				if (line.startsWith("OK ")) {
					this.phase = "bus";
					const leftover = Buffer.from(this.authBuf, "utf8");
					this.authBuf = "";
					this.sock.write("BEGIN\r\n");
					if (leftover.length > 0) this.onData(leftover);
					if (this.bootResolve) this.bootResolve();
				} else if (line.startsWith("REJECTED") || line.startsWith("ERROR")) {
					throw new Error(`D-Bus auth failed: ${line.slice(0, 80)}`);
				}
			}
			if (this.authBuf.length > 64 * 1024) throw new Error("D-Bus auth buffer overflow");
			return;
		}
		if (this.phase !== "bus") return;
		this.rx = this.rx.length === 0 ? chunk : Buffer.concat([this.rx, chunk]);
		while (this.phase === "bus") {
			const frameLen = nextFrameLength(this.rx);
			if (frameLen === -1) break;
			const frame = Buffer.from(this.rx.subarray(0, frameLen));
			this.rx = this.rx.subarray(frameLen);
			this.dispatchFrame(frame);
		}
	}

	dispatchFrame(frame) {
		const msg = decodeDbusFrame(frame);
		if (msg.type === MESSAGE_TYPE_METHOD_RETURN || msg.type === MESSAGE_TYPE_ERROR) {
			const replySerial = msg.headers[HEADER_REPLY_SERIAL];
			const entry = typeof replySerial === "number" ? this.calls.get(replySerial) : undefined;
			// 已超时的请求已从 calls 删除，迟到回执在这里自然被忽略，不影响其它并发请求。
			if (!entry) return;
			this.calls.delete(replySerial);
			clearTimeout(entry.timer);
			if (msg.type === MESSAGE_TYPE_ERROR) {
				let detail = "D-Bus method error";
				try {
					detail = msg.reader.str();
				} catch {
					// 某些 ERROR 帧无字符串 body
				}
				entry.reject(new Error(`${msg.headers[HEADER_ERROR_NAME] ?? "DBusError"}: ${shortMessage(detail)}`));
			} else {
				entry.resolve(msg);
			}
			return;
		}
		if (msg.type === MESSAGE_TYPE_SIGNAL) {
			try {
				this.onSignal(msg);
			} catch {
				// 单个信号处理异常不得中断 socket 帧流
			}
		}
	}

	nextSerialNumber() {
		for (let i = 0; i < 0xffffffff; i++) {
			const candidate = this.nextSerial >>> 0 || 1;
			this.nextSerial = (candidate + 1) >>> 0 || 1;
			if (!this.calls.has(candidate)) return candidate;
		}
		throw new Error("No available D-Bus serial");
	}

	call({ destination, path, interfaceName, member, signature = "", body = Buffer.alloc(0), timeoutMs = 5_000 }) {
		if (this.closed || this.phase !== "bus") return Promise.reject(this.closedError ?? new Error("D-Bus connection not ready"));
		const serial = this.nextSerialNumber();
		const frame = buildMethodCall({ serial, destination, path, interfaceName, member, signature, body });
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.calls.delete(serial);
				reject(new Error("dbus-call-timeout"));
			}, timeoutMs);
			this.calls.set(serial, { resolve, reject, timer });
			try {
				this.sock.write(frame, (err) => {
					if (err) {
						const entry = this.calls.get(serial);
						if (!entry) return;
						this.calls.delete(serial);
						clearTimeout(entry.timer);
						entry.reject(err);
					}
				});
			} catch (err) {
				this.calls.delete(serial);
				clearTimeout(timer);
				reject(err);
			}
		});
	}

	handleSocketError(err) {
		if (this.closed) return;
		const error = err instanceof Error ? err : new Error(err === undefined ? "D-Bus disconnected" : String(err));
		this.closed = true;
		this.closedError = error;
		this.phase = "closed";
		if (this.bootReject) this.bootReject(error);
		for (const [serial, entry] of this.calls) {
			clearTimeout(entry.timer);
			entry.reject(error);
			this.calls.delete(serial);
		}
		try {
			this.sock?.destroy();
		} catch {
			// 已断开
		}
		this.onDisconnect(error);
	}

	close() {
		this.handleSocketError(new Error("D-Bus client closed"));
	}
}

function encodeSingleStringBody(text) {
	const w = new ByteWriter(128);
	w.str(text);
	return w.finish();
}

/** 侧车主循环：连接会话总线 → ready → 处理 NDJSON 命令，返回可停止句柄。 */
export function startLinuxNotificationHost(options = {}) {
	const env = options.env ?? process.env;
	const notifyTimeoutMs = resolveTimeout(options.notifyTimeoutMs ?? env.PIDECK_TOAST_NOTIFY_TIMEOUT_MS, DEFAULT_NOTIFY_TIMEOUT_MS);
	const bootTimeoutMs = resolveTimeout(options.bootTimeoutMs ?? env.PIDECK_TOAST_BOOT_TIMEOUT_MS, DEFAULT_BOOT_TIMEOUT_MS, 50);
	const expectedPpid = options.expectedPpid ?? process.ppid;
	const writeOut = options.writeOut ?? ((obj) => process.stdout.write(`${JSON.stringify(obj)}\n`));
	const exitFn = options.exitFn ?? ((code) => process.exit(code));

	let client = null;
	let supportsActions = false;
	let ready = false;
	let stopping = false;
	const inflightIds = new Set();
	const liveNotifications = new Map(); // notificationId -> hostId

	const emit = (obj) => {
		try {
			writeOut(obj);
		} catch {
			// stdout 关闭（EPIPE）时由 shutdown 退出
		}
	};

	const shutdown = (code = 0) => {
		if (stopping) return;
		stopping = true;
		clearInterval(watchdog);
		try {
			client?.close();
		} catch {
			// ignore
		}
		if (options.exitFn || !options.deferExit) exitFn(code);
	};

	const watchdog = setInterval(() => {
		// 父进程被 SIGKILL 时 stdin 不一定及时触发 close（尤其管道被其它子进程继承），ppid 变化 + 存活探测双保险。
		const reparented = expectedPpid > 1 && process.ppid !== expectedPpid;
		let dead = false;
		// ppid <= 1（已被 init 收养/容器异常场景）时不要 kill(0/负 pid) 探测，避免误伤进程组。
		if (expectedPpid > 1) {
			try {
				process.kill(expectedPpid, 0);
			} catch (err) {
				if (err && err.code === "ESRCH") dead = true;
			}
		}
		if (reparented || dead) shutdown(0);
	}, 2_000);
	watchdog.unref?.();

	const handleSignal = (msg) => {
		const parsed = parseNotificationSignal(msg);
		if (!parsed) return;
		const hostId = liveNotifications.get(parsed.notificationId);
		if (hostId === undefined) return;
		liveNotifications.delete(parsed.notificationId);
		if (parsed.type === "activated" && parsed.actionKey === "default") {
			emit({ type: "activated", id: hostId });
			return;
		}
		// 非 default 按钮动作只解除点击映射，不触发“打开会话”，由 closed 让主进程回收回调。
		emit({ type: "closed", id: hostId });
	};

	const buildHints = () => {
		const hints = { "sender-pid": ["x", BigInt(expectedPpid > 1 ? expectedPpid : 0)] };
		const desktopRaw = String(env.CHROME_DESKTOP ?? "").trim();
		if (desktopRaw) {
			const desktop = cleanText(desktopRaw.replace(/\.desktop$/i, ""), 128);
			if (desktop) hints["desktop-entry"] = ["s", desktop];
		}
		return hints;
	};

	const handleCommand = (line) => {
		let msg;
		try {
			msg = JSON.parse(line);
		} catch {
			return;
		}
		if (msg && msg.type === "stop") {
			shutdown(0);
			return;
		}
		const req = sanitizeShowMessage(msg);
		if (!req) return;
		if (!ready || !client || stopping) {
			emit({ type: "failed", id: req.id, message: "notification host not ready" });
			return;
		}
		if (inflightIds.has(req.id)) {
			emit({ type: "failed", id: req.id, message: "duplicate toast id in flight" });
			return;
		}
		inflightIds.add(req.id);
		const label = req.actionLabel || (/zh/i.test(String(env.LANG ?? "")) ? "打开" : "Open");
		const body = encodeNotifyBody({
			appName: req.appName,
			replacesId: 0,
			icon: "",
			summary: req.title,
			body: req.body,
			actions: supportsActions ? ["default", label] : [],
			hints: buildHints(),
			expireTimeout: -1,
		});
		client
			.call({
				destination: NOTIFY_DESTINATION,
				path: NOTIFY_PATH,
				interfaceName: NOTIFY_INTERFACE,
				member: "Notify",
				signature: NOTIFY_METHOD_SIGNATURE,
				body,
				timeoutMs: notifyTimeoutMs,
			})
			.then((reply) => {
				inflightIds.delete(req.id);
				if (stopping) return;
				const notificationId = reply.reader.u32();
				if (liveNotifications.size >= MAX_LIVE_NOTIFICATIONS) {
					const oldestKey = liveNotifications.keys().next().value;
					liveNotifications.delete(oldestKey);
				}
				liveNotifications.set(notificationId, req.id);
				emit({ type: "shown", id: req.id });
			})
			.catch((err) => {
				inflightIds.delete(req.id);
				if (stopping) return;
				emit({ type: "failed", id: req.id, message: shortMessage(err) });
			});
	};

	let inputBuf = "";
	const onStdinData = (chunk) => {
		inputBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
		let nl;
		while ((nl = inputBuf.indexOf("\n")) !== -1) {
			const line = inputBuf.slice(0, nl);
			inputBuf = inputBuf.slice(nl + 1);
			// 超长单行即使和换行同 chunk 到达也必须在解析前拒绝，不能任由 while 消费掉。
			if (line.length > MAX_STDIN_BUFFER_CHARS) {
				shutdown(1);
				return;
			}
			if (line.trim()) handleCommand(line);
		}
		if (inputBuf.length > MAX_STDIN_BUFFER_CHARS) {
			inputBuf = "";
			shutdown(1);
		}
	};

	const run = (async () => {
		const addressInfo = options.addressInfo ?? parseSessionBusAddress(env.DBUS_SESSION_BUS_ADDRESS, { runtimeDir: env.XDG_RUNTIME_DIR });
		if (!addressInfo) throw new Error("No session D-Bus address available");
		client = new DbusClient({
			addressInfo,
			uid: options.uid,
			connectFn: options.connectFn,
			onSignal: handleSignal,
			onDisconnect: () => {
				// 启动阶段的连接/认证失败交给 run.catch 上报真实错误（ECONNREFUSED / auth failed 等），
				// 这里若提前 emit "dbus-disconnected" 会吞掉真实原因；ready 之后断连才算运行期 fatal。
				if (stopping || !ready) return;
				emit({ type: "fatal", message: "dbus-disconnected" });
				shutdown(1);
			},
		});
		// start 只等待 socket connect + AUTH OK（完成 BEGIN），之后进入方法调用阶段。
		await client.start(bootTimeoutMs);
		const info = await client.handshake();
		if (stopping) return;
		// 能力探测允许降级，但启动期间断开的总线无法再投递通知。
		if (client.closedError) throw client.closedError;
		supportsActions = info.supportsActions;
		ready = true;
		emit({ type: "ready", protocolVersion: PROTOCOL_VERSION });
	})();

	run.catch((err) => {
		if (stopping) return;
		emit({ type: "fatal", message: shortMessage(err) });
		shutdown(1);
	});

	const input = options.input ?? process.stdin;
	const useProcessSignals = options.useProcessSignals ?? !options.input;
	if (options.input) input.setEncoding?.("utf8");
	else input.setEncoding("utf8");
	input.on("data", onStdinData);
	input.on("end", () => shutdown(0));
	input.on("close", () => shutdown(0));
	input.on("error", () => shutdown(1));
	if (useProcessSignals) {
		const onSignalExit = () => shutdown(0);
		process.once("SIGTERM", onSignalExit);
		process.once("SIGINT", onSignalExit);
		process.stdout.on("error", (err) => {
			if (err && err.code === "EPIPE") shutdown(0);
		});
	}

	return {
		ready: run,
		stop: () => shutdown(0),
	};
}

/**
 * 是否为直接执行入口：Node ESM 会把 `import.meta.url` 解析成 realpath，而 `process.argv[1]`
 * 保留软链接路径（例如 Linux 下通过软链接的仓库目录、`/opt` 链接或软链接 resources 启动）。
 * 两侧统一取 realpath 比较，避免软链接路径启动时主入口判断为假、侧车静默退出 0。
 */
export function isMainModule(metaUrl = import.meta.url, argv1 = process.argv[1]) {
	if (!argv1) return false;
	try {
		return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
	} catch {
		return metaUrl === pathToFileURL(argv1).href;
	}
}

if (isMainModule()) {
	startLinuxNotificationHost();
}
