import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { VolcStreamSocket } from "./VolcengineStreamSession";

/**
 * 用 Electron 主进程的全局 `WebSocket` 建立豆包流式识别的连接。
 *
 * 为什么不引 `ws`：主进程跑的 Node 24 已内建 undici WebSocket，而它和 Electron 的实现在
 * 构造参数里都接受 `headers`（火山这条协议的鉴权全在握手头里，没有自定义头就完全连不上）。
 * 少一个原生依赖，包体积与安装面都不变——这是本项目对依赖的默认取舍。
 *
 * 代价是握手非 101 时，undici 只抛一个不含状态码的 error，再以 1006 关闭，响应正文被丢掉。
 * 403「资源没开通」因此和断网长得一样。失败且尚未 open 时，用一次带同样鉴权头的 Upgrade 请求
 * 把状态码和正文补回来；成功路径不发这第二次请求。
 */
type StreamSocketInit = { headers: Record<string, string> };

type StreamSocketEvent = { data?: unknown; code?: number };

type StreamSocketLike = {
	binaryType: string;
	close(): void;
	send(data: Uint8Array): void;
	addEventListener(type: string, listener: (event: StreamSocketEvent) => void): void;
};

/** 连接被对端关闭时的兜底关闭码（1006 = 异常断开，服务端正常收尾是 1000）。 */
const ABNORMAL_CLOSURE = 1006;
/** 探测只为分类已经失败的握手，挂住时不能拖过开流超时。 */
const PROBE_TIMEOUT_MS = 2_000;
const PROBE_BODY_LIMIT = 512;

export type VolcHandshakeProbe = { httpStatus: number; body: string };

/** 复现一次升级请求，只为读到非 101 的状态和正文。不跟随重定向，避免把鉴权头带到别的主机。 */
export function probeVolcHandshake(url: string, headers: Record<string, string>): Promise<VolcHandshakeProbe | undefined> {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (value: VolcHandshakeProbe | undefined) => {
			if (settled) return;
			settled = true;
			resolve(value);
		};
		let target: URL;
		try {
			target = new URL(url);
		} catch {
			finish(undefined);
			return;
		}
		const isSecure = target.protocol === "wss:" || target.protocol === "https:";
		if (!isSecure && target.protocol !== "ws:" && target.protocol !== "http:") {
			finish(undefined);
			return;
		}
		const request = (isSecure ? httpsRequest : httpRequest)(
			{
				protocol: isSecure ? "https:" : "http:",
				hostname: target.hostname,
				port: target.port || undefined,
				path: `${target.pathname}${target.search}`,
				method: "GET",
				headers: {
					...headers,
					Connection: "Upgrade",
					Upgrade: "websocket",
					"Sec-WebSocket-Version": "13",
					"Sec-WebSocket-Key": randomBytes(16).toString("base64"),
				},
				timeout: PROBE_TIMEOUT_MS,
			},
			(res) => {
				if ((res.statusCode ?? 0) === 101) {
					finish(undefined);
					res.destroy();
					return;
				}
				const chunks: Buffer[] = [];
				let size = 0;
				const done = () => finish({ httpStatus: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
				res.on("data", (chunk: Buffer) => {
					if (size >= PROBE_BODY_LIMIT) return;
					const slice = chunk.subarray(0, PROBE_BODY_LIMIT - size);
					chunks.push(slice);
					size += slice.length;
					if (size >= PROBE_BODY_LIMIT) {
						done();
						res.destroy();
					}
				});
				res.on("end", done);
				res.on("error", () => finish(undefined));
			},
		);
		request.on("timeout", () => {
			request.destroy();
			finish(undefined);
		});
		request.on("error", () => finish(undefined));
		request.end();
	});
}

export function createVolcStreamSocket(url: string, headers: Record<string, string>): VolcStreamSocket {
	const socket = new (WebSocket as unknown as new (url: string, init: StreamSocketInit) => StreamSocketLike)(url, { headers });
	socket.binaryType = "arraybuffer";
	let opened = false;
	let classifying = false;
	let classified = false;
	let pendingClose: number | undefined;
	const listeners: { error?: (value: unknown) => void; close?: (value: unknown) => void } = {};

	const deliverClose = (code: number) => listeners.close?.(code);
	const classifyThenClose = () => {
		if (classifying) return;
		classifying = true;
		void probeVolcHandshake(url, headers).then((result) => {
			classified = true;
			listeners.error?.(result);
			if (pendingClose !== undefined) deliverClose(pendingClose);
		});
	};

	socket.addEventListener("open", () => {
		opened = true;
	});
	socket.addEventListener("error", () => {
		if (opened) {
			listeners.error?.(undefined);
			return;
		}
		classifyThenClose();
	});
	socket.addEventListener("close", (event) => {
		const code = event.code ?? ABNORMAL_CLOSURE;
		if (opened) {
			deliverClose(code);
			return;
		}
		pendingClose = code;
		if (classified) deliverClose(code);
		else if (!classifying) classifyThenClose();
	});

	return {
		send(data) {
			socket.send(data);
		},
		close() {
			socket.close();
		},
		on(type, listener) {
			if (type === "error" || type === "close") {
				listeners[type] = listener;
				return;
			}
			socket.addEventListener(type, (event) => listener(type === "message" ? event.data : undefined));
		},
	};
}
