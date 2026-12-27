/**
 * 一次性补全侧车（`resources/pi-enhance-host.mjs`）的共享进程池。
 *
 * 为什么从「每命名空间独立进程」改为「按启动指纹共享池」：
 * 5 个消费者（提示词增强 / 输入预测 / 智能体调用 / 记忆学习 / 技能沉淀）底层跑的是
 * 同一脚本与同一 pi ModelRuntime，且侧车协议本来就按 `id` 路由并发 run。共享后
 * 最多只有 1 个常驻工作进程（代理指纹切换时旧忙进程进入 draining 排空后自退），
 * 同时每个消费方仍拥有独立的 EnhancePromptService 单飞道、独立 cancel 与独立 systemPrompt。
 *
 * 内存策略：
 * - Node 运行时统一注入 `PI_RPC_NODE_ARGS`（`--optimize-for-size --max-semi-space-size=1`），
 *   实测 Private Commit 约降 40%；bun 等非 Node 运行时不注入 V8 旗标，避免未知参数启动失败；
 * - 默认常驻（`idleExitMs = 0`），通过 `getIdlePids()` 交给主进程空闲工作集回收，避免高频
 *   输入预测（suggest）反复触发数秒乃至二十秒级的 SDK 冷启动。
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { EnhanceErrorKind } from "../../../shared/types/enhance";
import { PI_RPC_NODE_ARGS } from "../../v8HeapLimits";
import type { PiAuthHostLaunch } from "../auth/piAuthHostLaunch";

/** 助手协议版本；与 `resources/pi-enhance-host.mjs` 的 PROTOCOL_VERSION 对应。 */
export const PI_ENHANCE_PROTOCOL_VERSION = 1;

/** 助手脚本文件名（打包进 extraResources；dev 在 appPath/resources 下）。 */
export const PI_ENHANCE_HOST_FILENAME = "pi-enhance-host.mjs";

/**
 * 拉起进程到 ready 的上限：node 启动 + 加载 pi SDK，热缓存正常 1s 内。
 * 官方安装（managed install）的 dist/index.js 有几十 MB，冷缓存首次导入叠加
 * 杀毒实时扫描时实测可到十几秒（issue #341 的机器 15s 未 ready），因此留 30s。
 */
export const DEFAULT_ENHANCE_BOOT_TIMEOUT_MS = 30_000;

/** 助手 stdout 单行缓冲硬上限：协议帧都是小 JSON，超限即按协议错误结算。 */
export const MAX_ENHANCE_HOST_LINE_CHARS = 8 * 1024 * 1024;

/** 助手 stdout 记录（协议 v1）。仅主进程侧使用，不跨进程。 */
type HostRecord = { type: "ready"; protocolVersion?: number } | { type: "started"; id?: string } | { type: "delta"; id?: string; text?: string } | { type: "done"; id?: string; text?: string } | { type: "error"; id?: string; errorKind?: string; message?: string } | { type: "fatal"; stage?: string; message?: string };

export type EnhanceLogger = {
	debug: (message: string) => void;
	info: (message: string) => void;
	warn: (message: string) => void;
	error: (message: string) => void;
};

export type WorkerRunSink = {
	onDelta: (text: string) => void;
	onDone: (text: string) => void;
	onError: (kind: EnhanceErrorKind, message: string) => void;
	onDead: (kind: EnhanceErrorKind, message: string) => void;
};

export type EnhanceHostPoolOptions = {
	spawnFn?: typeof spawn;
	bootTimeoutMs?: number;
	/** 默认 0 = 常驻（配合空闲工作集回收）；单测或特定场景可传正数启用闲置退出。 */
	idleExitMs?: number;
	logger?: EnhanceLogger;
};

/** 收窄助手上报的错误分类；未知值退回 protocol，渲染层永远能选到文案。 */
const HOST_ERROR_KINDS = new Set<EnhanceErrorKind>(["invalid-request", "helper-missing", "wsl", "no-pi-entry", "spawn-failed", "sdk-unavailable", "model-not-found", "no-provider", "busy", "aborted", "timeout", "protocol", "model-error"]);

function mapHostErrorKind(kind: string | undefined, fallback: EnhanceErrorKind): EnhanceErrorKind {
	return kind && HOST_ERROR_KINDS.has(kind as EnhanceErrorKind) ? (kind as EnhanceErrorKind) : fallback;
}

/** 从原生 Error、跨 realm 错误或未知抛出值中提取稳定的可展示详情。 */
function getErrorMessage(error: unknown): string {
	if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") return error.message;
	return String(error);
}

/** 仅匹配 node / node.exe（含带版本号文件名），避免把 V8 旗标传给 bun 等其他运行时。 */
const NODE_RUNTIME_RE = /^node(?:[\d.-]*)?(?:\.exe)?$/i;

/** 组装侧车启动参数：Node 运行时前置低内存 V8 旗标，其它运行时保持原样。 */
export function buildEnhanceHostArgs(nodeExe: string, helperPath: string): string[] {
	const exeName = nodeExe.replace(/^.*[\\/]/, "");
	return NODE_RUNTIME_RE.test(exeName) ? [...PI_RPC_NODE_ARGS, helperPath] : [helperPath];
}

/**
 * 侧车进程的启动指纹：env（代理）与 SDK 入口都在 spawn 时固定，任一项变了就必须重建。
 * 用 \0 分隔，避免路径里恰好包含分隔符时拼出同一个键。
 */
function launchKey(launch: Extract<PiAuthHostLaunch, { ok: true }>): string {
	return [launch.nodeExe, launch.helperPath, launch.sdkEntry, launch.proxyKey ?? ""].join("\u0000");
}

/** 解析助手的一行 stdout；非 JSON 或结构异常返回 undefined（前向兼容）。 */
function parseHostRecord(line: string): HostRecord | undefined {
	const trimmed = line.trim();
	if (!trimmed) return undefined;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		if (typeof parsed !== "object" || parsed === null) return undefined;
		return typeof (parsed as { type?: unknown }).type === "string" ? (parsed as HostRecord) : undefined;
	} catch {
		return undefined;
	}
}

export class EnhanceHostWorker {
	readonly key: string;
	readonly ready: Promise<"ready" | "dead">;

	private readonly child: ChildProcessWithoutNullStreams;
	private readonly logger?: EnhanceLogger;
	private readonly bootTimeoutMs: number;
	private readonly idleExitMs: number;
	private readonly onTerminated: (worker: EnhanceHostWorker) => void;
	private readonly runs = new Map<string, WorkerRunSink>();

	private isReady = false;
	private dead = false;
	private draining = false;
	private bootWaiters = 0;
	private decoder = new StringDecoder("utf8");
	private buffer = "";
	private stderrTail: string[] = [];
	private bootTimer: NodeJS.Timeout | null = null;
	private idleTimer: NodeJS.Timeout | null = null;
	private lastFatalMessage: string | undefined;
	private notifyReady: (state: "ready" | "dead") => void = () => {};

	constructor(options: {
		key: string;
		launch: Extract<PiAuthHostLaunch, { ok: true }>;
		spawnFn: typeof spawn;
		bootTimeoutMs: number;
		idleExitMs: number;
		logger?: EnhanceLogger;
		onTerminated: (worker: EnhanceHostWorker) => void;
	}) {
		this.key = options.key;
		this.logger = options.logger;
		this.bootTimeoutMs = options.bootTimeoutMs;
		this.idleExitMs = options.idleExitMs;
		this.onTerminated = options.onTerminated;

		const args = buildEnhanceHostArgs(options.launch.nodeExe, options.launch.helperPath);
		// sdkEntry 必须进日志：助手报「加载失败/卡住」时，第一步就是核对它拿到的是
		// 哪个 node、哪个 SDK 入口（managed 安装的版本指针与手工测试未必同一个）。
		this.logger?.debug(`启动增强助手：${options.launch.nodeExe} ${args.join(" ")}（SDK: ${options.launch.sdkEntry}）`);
		const child = options.spawnFn(options.launch.nodeExe, args, {
			env: options.launch.env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		}) as ChildProcessWithoutNullStreams;
		this.child = child;

		const bootStartedAt = Date.now();
		this.ready = new Promise<"ready" | "dead">((resolveReady) => {
			let settled = false;
			this.notifyReady = (state) => {
				if (settled) return;
				settled = true;
				this.clearBootTimer();
				resolveReady(state);
			};
			this.bootTimer = setTimeout(() => {
				// 定时器阶段先于 poll 阶段：主进程事件循环繁忙时子进程已写出的 ready 可能还排在
				// 管道里，退一个事件循环回合再判死（issue #341）。
				setImmediate(() => {
					if (settled || this.dead) return;
					const elapsed = Date.now() - bootStartedAt;
					const tail = this.stderrTail.length ? `；stderr: ${this.stderrTail.join(" | ").replace(/\s*\n\s*/g, " | ")}` : "；子进程无任何 stderr 输出";
					const message = `增强助手 boot 超时（${elapsed}ms/${Math.round(this.bootTimeoutMs / 1000)}s）${tail}`;
					this.logger?.warn(message);
					this.terminate("boot-timeout", { kind: "sdk-unavailable", message });
				});
			}, this.bootTimeoutMs);
		});

		// write 的异步 EPIPE 不会被 try/catch 或 child 的 error 监听捕获。
		child.stdin.on("error", (error: Error) => {
			this.handleStdinError(error);
		});
		child.stdout.on("data", (chunk: Buffer) => {
			if (!this.dead) this.consumeStdout(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			if (this.dead) return;
			const line = chunk.toString("utf8").trim();
			if (line) this.stderrTail.push(line);
			if (this.stderrTail.length > 10) this.stderrTail.shift();
		});
		child.on("error", (error) => {
			if (this.dead) return;
			this.logger?.error(`增强助手进程错误：${error.message}`);
			this.terminate("spawn-failed", { kind: "spawn-failed", message: error.message });
		});
		child.on("close", (code) => {
			if (this.dead) return;
			const tail = this.stderrTail.at(-1);
			const message = `增强助手意外退出（code ${code ?? "null"}）${tail ? `：${tail}` : ""}`;
			this.logger?.warn(`增强助手退出（code ${code ?? "null"}）${tail ? `：${tail}` : ""}`);
			this.terminate("close", { kind: "protocol", message });
		});
	}

	isDead(): boolean {
		return this.dead;
	}

	isBusy(): boolean {
		return this.runs.size > 0 || this.bootWaiters > 0;
	}

	isIdleReady(): boolean {
		return !this.dead && this.isReady && this.runs.size === 0 && this.bootWaiters === 0;
	}

	getPid(): number | undefined {
		const pid = this.child.pid;
		return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : undefined;
	}

	addBootWaiter(): void {
		this.bootWaiters += 1;
		this.clearIdleTimer();
	}

	releaseBootWaiter(): void {
		if (this.bootWaiters > 0) this.bootWaiters -= 1;
		this.maybeRetireOrArmIdle();
	}

	markDraining(): void {
		this.draining = true;
		this.clearIdleTimer();
		this.maybeRetireOrArmIdle();
	}

	registerRun(id: string, sink: WorkerRunSink): void {
		this.clearIdleTimer();
		this.runs.set(id, sink);
	}

	unregisterRun(id: string): void {
		if (!this.runs.delete(id)) return;
		this.maybeRetireOrArmIdle();
	}

	send(message: unknown): { ok: true } | { ok: false; message: string } {
		if (this.dead) return { ok: false, message: "增强助手未运行，请重试" };
		try {
			this.child.stdin.write(`${JSON.stringify(message)}\n`);
			// 测试替身或某些 Writable 实现可能在 write() 内同步触发 stdin error 并终止进程。
			if (this.dead) return { ok: false, message: this.lastFatalMessage ?? "增强助手输入管道已关闭，请重试" };
			return { ok: true };
		} catch (error) {
			return { ok: false, message: this.handleStdinError(error) ?? "增强助手输入管道已关闭，请重试" };
		}
	}

	dispose(reason: string): void {
		this.terminate(reason);
	}

	private clearBootTimer(): void {
		if (!this.bootTimer) return;
		clearTimeout(this.bootTimer);
		this.bootTimer = null;
	}

	private clearIdleTimer(): void {
		if (!this.idleTimer) return;
		clearTimeout(this.idleTimer);
		this.idleTimer = null;
	}

	private maybeRetireOrArmIdle(): void {
		if (this.dead) return;
		if (this.runs.size > 0 || this.bootWaiters > 0) {
			this.clearIdleTimer();
			return;
		}
		if (this.draining) {
			this.terminate("drain-complete");
			return;
		}
		if (this.idleExitMs <= 0 || !this.isReady) return;
		this.clearIdleTimer();
		this.idleTimer = setTimeout(() => {
			this.idleTimer = null;
			if (this.dead || this.runs.size > 0 || this.bootWaiters > 0) return;
			this.terminate("idle-exit");
		}, this.idleExitMs);
		this.idleTimer.unref?.();
	}

	private handleStdinError(error: unknown): string | undefined {
		if (this.dead) return undefined;
		const message = `增强助手输入管道错误：${getErrorMessage(error)}`;
		this.logger?.error(message);
		this.terminate("stdin-error", { kind: "protocol", message });
		return message;
	}

	private terminate(reason: string, notify?: { kind: EnhanceErrorKind; message: string }): void {
		if (this.dead) return;
		this.dead = true;
		this.isReady = false;
		this.clearBootTimer();
		this.clearIdleTimer();
		this.buffer = "";
		this.decoder = new StringDecoder("utf8");
		if (notify) this.lastFatalMessage = notify.message;
		this.onTerminated(this);
		this.notifyReady("dead");
		this.logger?.debug(`停止增强助手（${reason}）`);
		try {
			this.child.kill();
		} catch {
			// 进程已死时的 kill 抛错可以忽略。
		}
		const runs = [...this.runs.values()];
		this.runs.clear();
		if (notify) {
			for (const sink of runs) sink.onDead(notify.kind, notify.message);
		}
	}

	private consumeStdout(chunk: Buffer): void {
		this.buffer += this.decoder.write(chunk);
		if (this.buffer.length > MAX_ENHANCE_HOST_LINE_CHARS) {
			const dropped = this.buffer.length;
			this.buffer = "";
			const message = "增强助手 stdout 行缓冲溢出";
			this.logger?.error(`${message}：丢弃 ${dropped} 字节无换行输出`);
			this.terminate("protocol", { kind: "protocol", message });
			return;
		}
		for (;;) {
			if (this.dead) return;
			const lf = this.buffer.indexOf("\n");
			if (lf === -1) break;
			const line = this.buffer.slice(0, lf);
			this.buffer = this.buffer.slice(lf + 1);
			if (!line.trim()) continue;
			const record = parseHostRecord(line);
			// 非法行必须留痕：SDK/扩展往 stdout 混进一行无换行的日志，会让紧跟其后的
			// ready 与它拼成一行解析失败，表现为「boot 超时但助手其实已经 ready」。
			if (!record) this.logger?.warn(`增强助手 stdout 非法行（已忽略）：${JSON.stringify(line.slice(0, 200))}`);
			this.handleRecord(record);
		}
	}

	private handleRecord(record: HostRecord | undefined): void {
		if (!record) return;
		switch (record.type) {
			case "ready": {
				if (record.protocolVersion !== PI_ENHANCE_PROTOCOL_VERSION) {
					const message = `增强助手协议版本不匹配（${String(record.protocolVersion)}）`;
					this.logger?.error(`增强助手协议版本不匹配：助手=${String(record.protocolVersion)} 宿主=${PI_ENHANCE_PROTOCOL_VERSION}`);
					this.terminate("protocol-version", { kind: "protocol", message });
					return;
				}
				this.isReady = true;
				this.notifyReady("ready");
				this.maybeRetireOrArmIdle();
				return;
			}
			case "fatal": {
				const message = record.message ?? "增强助手启动失败";
				this.logger?.error(`增强助手致命错误（${record.stage ?? "unknown"}）：${message}`);
				this.terminate("fatal", { kind: "sdk-unavailable", message });
				return;
			}
			default:
				break;
		}
		if (!record.id) return;
		const sink = this.runs.get(record.id);
		if (!sink) return;
		switch (record.type) {
			case "started":
				break;
			case "delta":
				if (typeof record.text === "string" && record.text.length > 0) sink.onDelta(record.text);
				break;
			case "done":
				this.runs.delete(record.id);
				sink.onDone(typeof record.text === "string" ? record.text : "");
				this.maybeRetireOrArmIdle();
				break;
			case "error": {
				this.runs.delete(record.id);
				const kind = mapHostErrorKind(record.errorKind, "protocol");
				sink.onError(kind, record.message ?? "");
				this.maybeRetireOrArmIdle();
				break;
			}
		}
	}
}

export class EnhanceHostPool {
	private readonly spawnFn: typeof spawn;
	private readonly bootTimeoutMs: number;
	private readonly idleExitMs: number;
	private readonly logger?: EnhanceLogger;

	private readonly workers = new Map<string, EnhanceHostWorker>();
	private readonly drainingWorkers = new Set<EnhanceHostWorker>();
	private readonly lanes = new Set<symbol>();
	private disposed = false;

	constructor(options: EnhanceHostPoolOptions = {}) {
		this.spawnFn = options.spawnFn ?? spawn;
		this.bootTimeoutMs = options.bootTimeoutMs ?? DEFAULT_ENHANCE_BOOT_TIMEOUT_MS;
		this.idleExitMs = options.idleExitMs ?? 0;
		this.logger = options.logger;
	}

	registerLane(): symbol {
		const id = Symbol("enhance-lane");
		this.lanes.add(id);
		return id;
	}

	unregisterLane(laneId: symbol): void {
		if (!this.lanes.delete(laneId)) return;
		if (this.lanes.size === 0) this.dispose();
	}

	async acquire(launch: Extract<PiAuthHostLaunch, { ok: true }>, logger?: EnhanceLogger): Promise<EnhanceHostWorker | null> {
		if (this.disposed) return null;
		const key = launchKey(launch);
		let worker = this.workers.get(key);
		if (worker?.isDead()) {
			this.workers.delete(key);
			worker = undefined;
		}
		if (!worker) {
			// 指纹变化：空闲旧进程立即回收（保持至多 1 个空闲侧车），仍在跑任务的旧进程
			// 转入 draining 排空并在最后一个 run 结束后自动退出，不误杀其它消费方。
			for (const [otherKey, other] of [...this.workers.entries()]) {
				if (otherKey === key) continue;
				this.workers.delete(otherKey);
				if (other.isBusy()) {
					this.drainingWorkers.add(other);
					other.markDraining();
				} else {
					other.dispose("launch-changed");
				}
			}
			worker = new EnhanceHostWorker({
				key,
				launch,
				spawnFn: this.spawnFn,
				bootTimeoutMs: this.bootTimeoutMs,
				idleExitMs: this.idleExitMs,
				logger: logger ?? this.logger,
				onTerminated: (terminated) => {
					if (this.workers.get(terminated.key) === terminated) this.workers.delete(terminated.key);
					this.drainingWorkers.delete(terminated);
				},
			});
			this.workers.set(key, worker);
		}
		worker.addBootWaiter();
		const state = await worker.ready;
		if (state !== "ready" || worker.isDead() || this.disposed) {
			worker.releaseBootWaiter();
			return null;
		}
		return worker;
	}

	getIdlePids(): number[] {
		const pids: number[] = [];
		for (const worker of this.workers.values()) {
			if (!worker.isIdleReady()) continue;
			const pid = worker.getPid();
			if (pid !== undefined) pids.push(pid);
		}
		return pids;
	}

	dispose(): void {
		this.disposed = true;
		const all = [...this.workers.values(), ...this.drainingWorkers];
		this.workers.clear();
		this.drainingWorkers.clear();
		for (const worker of all) worker.dispose("dispose");
	}
}
