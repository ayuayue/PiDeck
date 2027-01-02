import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { LARGE_NDJSON_LINE_PARSE_CHARS, MAX_NDJSON_LINE_BYTES } from "../ndjsonLineGuards";
import { createNdjsonLinePump } from "../ndjsonLinePump";

export type RpcResponse = {
	id?: string;
	type: "response";
	command: string;
	success: boolean;
	data?: unknown;
	error?: string;
};

type PendingRequest = {
	resolve: (response: RpcResponse) => void;
	reject: (error: Error) => void;
	timer: NodeJS.Timeout;
};

/** 超过该长度的 JSONL 行延后到 setImmediate 再 JSON.parse，避免 stdout data 回调堵住主进程。（共享护栏见 ndjsonLineGuards） */
export const LARGE_RPC_LINE_PARSE_CHARS = LARGE_NDJSON_LINE_PARSE_CHARS;

/** 单行缓冲硬上限：无 LF 的失控输出（启动脚本打印二进制/死循环刷屏）会让行缓冲无界增长。（共享护栏见 ndjsonLineGuards） */
export const MAX_RPC_LINE_BYTES = MAX_NDJSON_LINE_BYTES;

/** 溢出诊断只看帧头这么多字节：够认出 type/command/id，又不把 base64 正文抄进日志。 */
const OVERFLOW_HEAD_BYTES = 4096;

/** 帧头里可安全回显的标识字段（响应带 type/command，事件带 type，ACP 风格帧带 method/id）。 */
const FRAME_HEAD_FIELDS = /"(type|command|method|id)"\s*:\s*"([^"\\]{1,48})"/g;

/** 从超长帧的头部字节里取出标识字段，只用于日志定位是哪一类消息把帧撑爆。 */
function describeFrameHead(head: string): string {
	const seen = new Set<string>();
	const fields: string[] = [];
	for (const match of head.matchAll(FRAME_HEAD_FIELDS)) {
		if (seen.has(match[1])) continue;
		seen.add(match[1]);
		fields.push(`${match[1]}=${match[2]}`);
	}
	return fields.length > 0 ? ` (frame: ${fields.join(" ")})` : "";
}

export class PiRpcClient extends EventEmitter {
	/**
	 * 行泵（Buffer 分段版，2027-02 性能治理）：字符串版 `buffer += chunk` 后立即
	 * indexOf("\n") 会让每个 data 事件对已累积全长做一次扁平化拷贝——pi 的大
	 * tool_result / get_entries 帧（上限 32MiB）按 64KB chunk 就是百余次全长拷贝。
	 * 溢出语义：剩余未成行缓冲超过 MAX_RPC_LINE_BYTES 时丢当前帧并从下一个 LF 重新对齐
	 * （只清缓冲会让其后所有帧错位，请求/响应配对永久失配）。
	 */
	private readonly linePump = createNdjsonLinePump((line) => {
		this.handleLine(line);
		return true;
	});
	private readonly pending = new Map<string, PendingRequest>();
	/** 延后分发的行按到达顺序排队，保证同一 client 的 response/event 不乱序。 */
	private parseQueue: Promise<void> = Promise.resolve();
	/** parseQueue 里尚未分发的行数；非 0 时后到的小行也必须排队，不能越过前面的大行。 */
	private queuedLines = 0;
	/**
	 * close() 后 client 为终态：pi 已死/从未起来，再写 stdin 只会拿到
	 * ERR_STREAM_DESTROYED（未监听的 stream error 会变成 uncaughtException），
	 * 新请求也必须立刻失败——否则调用方（如启动握手）会为一个不会再来的响应干等满超时。
	 */
	private closed = false;
	private closeReason: Error | null = null;

	constructor(
		private readonly stdin: NodeJS.WritableStream,
		stdout: NodeJS.ReadableStream,
	) {
		super();
		// 断管兑底：pi 死亡与 child 'close' 派发→rpcClient.close() 之间有异步窗口，
		// 期间并发到达的 send/sendRaw 会写到断管道上（POSIX 报 EPIPE、Windows 报 EOF）；
		// 未监听的 stdin error 会炸掉主进程。请求结账由 pending 超时与 close() 负责，
		// 这里只吞写端异常，不改变任何可见行为。
		this.stdin.on("error", () => {});
		stdout.on("data", (chunk) => this.consumeChunk(chunk));
		stdout.on("end", () => this.consumeEnd());
	}

	request(command: Record<string, unknown>, timeoutMs = 30_000, onResponse?: (response: RpcResponse) => void): Promise<RpcResponse> {
		const id = String(command.id ?? randomUUID());
		const payload = { ...command, id };

		// 进程已收尾：直接以 close 原因失败。启动握手时 spawn 失败与 get_state 请求存在竞态，
		// 若这里不短路，用户要等满 rpcTimeout（默认 10 分钟）才看到「启动失败」。
		if (this.closed) {
			return Promise.reject(this.closeReason ? new Error(`${this.closeReason.message} (RPC command not sent: ${String(command.type)})`) : new Error(`RPC client closed: ${String(command.type)}`));
		}

		const promise = new Promise<RpcResponse>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				// 错误文本带超时时长，方便 toast/诊断卡直接看出是等待过久而非连接断开
				reject(new Error(`RPC command timed out after ${timeoutMs}ms: ${String(command.type)}`));
			}, timeoutMs);

			// Apply request-specific state before the next line in this stdout chunk.
			const receive = (response: RpcResponse) => {
				try {
					onResponse?.(response);
					resolve(response);
				} catch (error) {
					reject(error);
				}
			};
			this.pending.set(id, { resolve: receive, reject, timer });
		});

		this.write(payload);
		return promise;
	}

	notify(command: Record<string, unknown>) {
		this.write(command);
	}

	/** 直接向 pi 的 stdin 写入原始 JSONL，不经过 pending 跟踪（用于 extension_ui_response 等消息） */
	sendRaw(payload: Record<string, unknown>) {
		if (this.closed) return;
		this.stdin.write(`${JSON.stringify(payload)}\n`);
	}

	close(error?: Error) {
		if (this.closed) return;
		this.closed = true;
		this.closeReason = error ?? null;
		for (const [id, pending] of this.pending) {
			clearTimeout(pending.timer);
			pending.reject(error ?? new Error(`RPC client closed before response: ${id}`));
		}
		this.pending.clear();
	}

	private write(payload: Record<string, unknown>) {
		// close 之后不再触碰 stdin：管道已被销毁，写入会抛 ERR_STREAM_DESTROYED
		// 或以未监听 error 事件的形式冒泡成未捕获异常。
		if (this.closed) return;
		// 记录发出的 RPC 命令，方便调试
		this.emit("log", { direction: "send", data: payload });
		// pi RPC 使用严格 JSONL 协议；每条命令必须以 LF 结尾，不能依赖 readline 之类的宽松分行。
		this.stdin.write(`${JSON.stringify(payload)}\n`);
	}

	private consumeChunk(chunk: Buffer | string) {
		// 先切行再判剩余未成行缓冲（完整合法行不受残端失控影响）；
		// 剩余超上限 = 这一帧本身就超过上限（图片 base64 撑大）或 stdout 被无换行的
		// 失控输出污染。两种情况下都只能丢这一帧，但**必须对齐到下一个 LF**：只清空
		// 缓冲会把超长帧的尾巴当成下一帧起始，其后所有帧边界全错位（图片会话曾因此
		// 每天出现「发得出去、收不回来」，只能重开会话）。
		this.linePump.push(chunk);
		if (this.closed || this.linePump.bufferedBytes <= MAX_RPC_LINE_BYTES) return;
		const head = this.linePump.peekHead(OVERFLOW_HEAD_BYTES);
		const droppedBytes = this.linePump.discardUntilNewline();
		this.emit("protocol-error", `rpc line buffer overflow: dropped ${droppedBytes} bytes without newline${describeFrameHead(head)}; re-aligning at next line break`);
	}

	private consumeEnd() {
		// 残行（无 LF 结尾）也算一行；跨 chunk 多字节字符已在分段中保全
		this.linePump.end();
	}

	private handleLine(line: string) {
		if (!line.trim()) return;
		// 小行在队列空闲时仍同步解析，保持流式 token 低延迟；大行（get_entries / 巨型事件）
		// 让出事件循环，关窗/设置 IPC 才能在 JSON.parse 完成前被处理。
		// 队列非空时小行也要排队：否则大行后紧跟的 agent_end / response 会先于大行分发
		// （与 AcpConnection.handleLine 同一不变式）。
		const large = line.length > LARGE_RPC_LINE_PARSE_CHARS;
		if (!large && this.queuedLines === 0) {
			this.dispatchParsedLine(line);
			return;
		}
		this.queuedLines += 1;
		this.parseQueue = this.parseQueue.then(
			() =>
				new Promise<void>((resolve) => {
					const run = () => {
						// 监听器抛错时也要推进队列，否则其后所有行永久卡住；异常本身不在这里吞掉，
						// 仍从 setImmediate / microtask 冒成未捕获异常，与同步分发路径一样可见。
						try {
							this.dispatchParsedLine(line);
						} finally {
							this.queuedLines -= 1;
							resolve();
						}
					};
					if (large) setImmediate(run);
					else queueMicrotask(run);
				}),
		);
	}

	private dispatchParsedLine(line: string) {
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			// stdout 被非 JSON 内容污染时保留原文，方便用户排查 PATH、pi 版本或启动脚本问题。
			this.emit("protocol-error", line);
			return;
		}

		// 记录收到的 RPC 消息，方便调试
		this.emit("log", { direction: "recv", data: message });

		if (this.isResponse(message) && message.id && this.pending.has(message.id)) {
			const pending = this.pending.get(message.id)!;
			this.pending.delete(message.id);
			clearTimeout(pending.timer);
			pending.resolve(message);
			return;
		}

		this.emit("event", message);
	}

	private isResponse(value: unknown): value is RpcResponse {
		return Boolean(value && typeof value === "object" && (value as { type?: unknown }).type === "response");
	}
}
