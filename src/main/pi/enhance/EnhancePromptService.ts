/**
 * 提示词增强的宿主侧服务。
 *
 * 职责：按需拉起/复用一个常驻助手进程（`resources/pi-enhance-host.mjs`，复用
 * 用户自己那套 pi 的 ModelRuntime），把助手的 NDJSON 记录转译成共享契约的事件，
 * 按渲染层回调转发（delta/done/aborted/error，全部按 runId 配对）。
 *
 * 为什么是常驻单进程而不是每次一个：增强是高频小操作，进程冷启动（node + pi
 * SDK）会让每次点击都多等约 1s；且旧 run 必须能被新 run 打断，常驻进程让
 * 「取消旧的、立即起新的」在同一进程内完成，不产生进程风暴。
 *
 * 与认证助手（PiAuthService，一次操作一个进程）不同，这里同进程串行跑多个
 * run：每个记录都带 id，宿主只认 `activeRun.id`，旧 id 的迟到记录直接丢弃。
 * 生命周期纪律（本文件是所有清理路径的唯一归属地）：
 * - 新 run 到来时先取消助手侧旧 run 并本地结算（回调 onAborted），再发 complete；
 *   受理路径经 acceptChain 串行化，避免两次点击在 boot 等待窗口内交错双跑；
 * - run 超时 / 助手退出 / spawn 失败 / dispose 都会结算 activeRun；
 * - 助手进程意外退出后允许下次调用重新拉起（childReady 复位即重试路径）。
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import type { EnhanceErrorKind, EnhanceRunInput } from "../../../shared/types/enhance";
import type { AgentThinkingLevel } from "../../../shared/types/agentProfile";
import { DEFAULT_ENHANCE_SYSTEM_PROMPT } from "../../../shared/enhanceSystemPrompt";
import type { AppLogger } from "../../logging/AppLogger";
import type { PiAuthHostLaunch, PiAuthHostLaunchFailureReason } from "../auth/piAuthHostLaunch";

/** 助手协议版本；与 `resources/pi-enhance-host.mjs` 的 PROTOCOL_VERSION 对应。 */
export const PI_ENHANCE_PROTOCOL_VERSION = 1;

/** 助手脚本文件名（打包进 extraResources；dev 在 appPath/resources 下）。 */
export const PI_ENHANCE_HOST_FILENAME = "pi-enhance-host.mjs";

/**
 * 拉起进程到 ready 的上限：node 启动 + 加载 pi SDK，热缓存正常 1s 内。
 * 官方安装（managed install）的 dist/index.js 有几十 MB，冷缓存首次导入叠加
 * 杀毒实时扫描时实测可到十几秒（issue #341 的机器 15s 未 ready），因此留 30s。
 */
const DEFAULT_BOOT_TIMEOUT_MS = 30_000;
/**
 * 单次增强的上限：模型首 token 在慢供应商/推理档上可能要几十秒，完整改写
 * 千字草稿也就一两分钟；5 分钟足够宽，同时保证进程不会无限期挂着。
 */
const DEFAULT_RUN_TIMEOUT_MS = 5 * 60_000;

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

/** 一次 run 的终端回调集：每个回调在整个生命周期内恰好被调用一次。 */
export type EnhanceRunCallbacks = {
	onDelta: (text: string) => void;
	onDone: (text: string) => void;
	onAborted: () => void;
	onError: (errorKind: EnhanceErrorKind, message: string) => void;
};

/**
 * 服务层 run 入参：渲染层契约（EnhanceRunInput）之上多一个可选的 systemPrompt。
 *
 * 为什么只在主进程侧：智能体的一次性调用由主进程按 agentId 解析角色设定，渲染层
 * 永远只能传 agentId（见 shared/types/agentProfile.ts）。若把该字段并进共享
 * EnhanceRunInput，enhance:run 的 IPC 校验（parseEnhanceRunInput 按共享类型收口）就被
 * 绕过——渲染层可以把任意系统指令塞进模型。缺省不传 = 内置增强模板，提示词增强的
 * 线上行为逐字节不变（守卫：tests/enhancePromptService.test.mjs）。
 */
export type EnhanceServiceRunInput = EnhanceRunInput & { systemPrompt?: string; purpose?: "suggest"; thinkingLevel?: AgentThinkingLevel };

export type EnhanceAcceptResult = { ok: true; runId: string } | { ok: false; errorKind: EnhanceErrorKind; message: string };

export type EnhancePromptServiceOptions = {
	/**
	 * 由装配层注入：需要 app 路径、settings 与 PiLocator，服务本身不碰 electron。
	 * 入参是本次要用的模型：常驻进程的 env（代理）在 spawn 时就固定，
	 * 名单模式下同一个进程不能同时服务「走代理」和「直连」的模型，
	 * 所以要按模型现求值，指纹变了再重建进程。
	 */
	resolveLaunch: (run?: { provider?: string; modelId?: string }) => PiAuthHostLaunch;
	/**
	 * 现求值用户自定义的增强模板（装配层从 settings 读取）。只在调用方未显式提供
	 * systemPrompt 时生效：智能体市场 / 输入预测 / 记忆学习各自带主进程角色设定，
	 * 不能因为用户改了增强模板就被换掉。
	 */
	resolveSystemPrompt?: () => string | undefined;
	logger?: EnhanceLogger;
	/** 便于单测替换 spawn；默认用 node:child_process。 */
	spawnFn?: typeof spawn;
	/** 超时可覆盖：单测用它缩短等待，生产用默认值。 */
	timeouts?: { boot?: number; run?: number };
};

const LAUNCH_FAILURE_HINT: Record<PiAuthHostLaunchFailureReason, string> = {
	wsl: "pi 运行在 WSL 中，提示词增强暂不可用。",
	"no-pi-entry": "找不到 pi 可加载的 JS 入口（可能是编译版单文件 pi），提示词增强暂不可用。",
	"helper-missing": "应用缺少增强助手文件 resources/pi-enhance-host.mjs，请重新安装或更新 PiDeck。",
};

/** 本地结算时各错误分类的默认详情；不覆盖助手/调用方给出的具体原因。 */
const SETTLE_FALLBACK_MESSAGE: Partial<Record<EnhanceErrorKind, string>> = {
	timeout: "增强请求超时，已自动停止",
	protocol: "增强请求失败",
	"model-error": "模型返回错误",
};

/**
 * 把启动失败原因归一到共享契约的错误分类。
 * 三种原因对用户都是「这条通道现在起不来」，细节靠 message 区分。
 */
function mapLaunchFailure(reason: PiAuthHostLaunchFailureReason): { errorKind: EnhanceErrorKind; message: string } {
	return { errorKind: "sdk-unavailable", message: LAUNCH_FAILURE_HINT[reason] };
}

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

/**
 * 侧车进程的启动指纹：env（代理）与 SDK 入口都在 spawn 时固定，任一项变了就必须重建。
 * 用 \0 分隔，避免路径里恰好包含分隔符时拼出同一个键。
 */
function launchKey(launch: Extract<PiAuthHostLaunch, { ok: true }>): string {
	return [launch.nodeExe, launch.helperPath, launch.sdkEntry, launch.proxyKey].join("\u0000");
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

export class EnhancePromptService {
	private readonly resolveLaunch: (run?: { provider?: string; modelId?: string }) => PiAuthHostLaunch;
	private readonly resolveSystemPrompt?: () => string | undefined;
	private readonly logger?: EnhanceLogger;
	private readonly spawnFn: typeof spawn;
	private readonly bootTimeoutMs: number;
	private readonly runTimeoutMs: number;

	private disposed = false;
	private child: ChildProcessWithoutNullStreams | null = null;
	/** 当前进程的启动指纹（node / 助手脚本 / SDK 入口 / 代理 env）；与本次求值不符则重建。 */
	private childKey: string | null = null;
	/** 当前进程的 boot 完成信号："ready" 可用；"dead" 表示本进程不可用（下次重拉）。 */
	private childReady: Promise<"ready" | "dead"> | null = null;
	private notifyReady: () => void = () => {};
	private notifyDead: () => void = () => {};
	private decoder = new StringDecoder("utf8");
	private buffer = "";
	private activeRun: { id: string; callbacks: EnhanceRunCallbacks; timer: NodeJS.Timeout; accepted: boolean } | null = null;
	private stderrTail: string[] = [];
	/** 受理路径互斥：同一时刻只有一次 enhance() 在走 settle→boot→write 序列。 */
	private acceptChain: Promise<unknown> = Promise.resolve();
	/** cancel 也要作废尚未登记 activeRun 的排队/boot 请求，避免切会话后晚发模型调用。 */
	private cancelGeneration = 0;

	constructor(options: EnhancePromptServiceOptions) {
		this.resolveLaunch = options.resolveLaunch;
		this.resolveSystemPrompt = options.resolveSystemPrompt;
		this.logger = options.logger;
		this.spawnFn = options.spawnFn ?? spawn;
		this.bootTimeoutMs = options.timeouts?.boot ?? DEFAULT_BOOT_TIMEOUT_MS;
		this.runTimeoutMs = options.timeouts?.run ?? DEFAULT_RUN_TIMEOUT_MS;
	}

	/**
	 * 发起一次增强。受理成功后，终态一律通过回调送达（done/aborted/error 各恰好
	 * 一次）；受理失败（通道起不来）同步返回错误。
	 */
	enhance(input: EnhanceServiceRunInput, callbacks: EnhanceRunCallbacks): Promise<EnhanceAcceptResult> {
		if (this.disposed) return Promise.resolve({ ok: false, errorKind: "sdk-unavailable", message: "提示词增强服务已停止" });
		const cancelGeneration = this.cancelGeneration;
		const accepted = this.acceptChain.then(
			() => this.acceptInternal(input, callbacks, cancelGeneration),
			() => this.acceptInternal(input, callbacks, cancelGeneration),
		);
		this.acceptChain = accepted.then(
			() => undefined,
			() => undefined,
		);
		return accepted;
	}

	/** 串行化的受理实现：打断旧的 → 确保 helper 进程 ready → 登记 run → 下发。 */
	private async acceptInternal(input: EnhanceServiceRunInput, callbacks: EnhanceRunCallbacks, cancelGeneration: number): Promise<EnhanceAcceptResult> {
		if (cancelGeneration !== this.cancelGeneration) return { ok: false, errorKind: "aborted", message: "增强请求已取消" };
		// 先停掉助手侧旧模型流，再本地结算；替换活动 run 不作废其它已排队的受理请求。
		this.cancelActiveRun();
		const boot = await this.ensureChild({ provider: input.provider, modelId: input.modelId });
		// 冷启动可等待数秒；期间的取消必须在产生模型请求前生效，不能等 runId 返回后撤回。
		if (cancelGeneration !== this.cancelGeneration) return { ok: false, errorKind: "aborted", message: "增强请求已取消" };
		if (boot !== "ready") {
			return { ok: false, errorKind: "sdk-unavailable", message: "增强助手启动失败，请重试" };
		}
		const child = this.child;
		if (!child) return { ok: false, errorKind: "sdk-unavailable", message: "增强助手启动失败，请重试" };
		const runId = randomUUID();
		// 先登记 activeRun，再写 complete：Writable 可能在 write() 内同步发出 error，
		// 只有这样 stdin 错误处理器才能立即结算本次 run。此时先标记为未受理，
		// 因为写入失败时回调不能与同步的 ok:false 结果同时对外发出。
		const timer = setTimeout(() => {
			this.logger?.warn(`增强请求超时（${Math.round(this.runTimeoutMs / 1000)}s）：runId=${runId}`);
			this.sendToHelper({ cmd: "cancel", id: runId });
			if (this.activeRun?.id === runId) this.settleActive("timeout");
		}, this.runTimeoutMs);
		// 定时器必须在写入首帧前就存在：异步 stdin error 可能紧跟 write() 触发，
		// 此时错误处理会同步清理 activeRun，不能留下一个永不结算的定时器。
		this.activeRun = { id: runId, callbacks, timer, accepted: false };
		// 智能体的一次性调用会带自己的角色设定；空白值视作未提供，回落内置增强模板。
		// 优先级：调用方显式角色设定（智能体/预测/记忆）> 用户自定义增强模板 > 内置模板。
		const systemPrompt = input.systemPrompt?.trim() || this.resolveSystemPrompt?.()?.trim() || DEFAULT_ENHANCE_SYSTEM_PROMPT;
		// 输入预测与增强共用一条补全协议，但语义不同：sidecar 对 purpose="suggest" 不追加
		// 「只改写最后一条草稿」约束（历史是待预测的对话，不是待改写的正文）。
		const sent = this.sendToHelper({
			cmd: "complete",
			id: runId,
			provider: input.provider,
			modelId: input.modelId,
			systemPrompt,
			userText: input.userText,
			...(input.purpose ? { purpose: input.purpose } : {}),
			...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
			...(input.context?.length ? { context: input.context } : {}),
		});
		if (!sent.ok) {
			if (this.activeRun?.id === runId) this.settleActive("protocol", sent.message);
			else clearTimeout(timer);
			return { ok: false, errorKind: "protocol", message: sent.message };
		}
		if (this.activeRun?.id !== runId) {
			clearTimeout(timer);
			return { ok: false, errorKind: "protocol", message: "增强助手输入管道已关闭，请重试" };
		}
		this.activeRun.accepted = true;
		return { ok: true, runId };
	}

	/** 取消活动 run 以及已经提交、尚在排队或等待 boot 的请求。 */
	cancel(): void {
		this.cancelGeneration += 1;
		this.cancelActiveRun();
	}

	/** 只结算活动 run；内部请求替换不能推进外部取消代数。 */
	private cancelActiveRun(): void {
		const run = this.activeRun;
		if (!run) return;
		this.sendToHelper({ cmd: "cancel", id: run.id });
		this.settleActive("aborted");
	}

	/** 应用退出时由装配层调用；结算一切并停掉助手进程。 */
	dispose(): void {
		this.disposed = true;
		this.cancelGeneration += 1;
		this.settleActive("aborted");
		this.killChild("dispose");
	}

	// ------------------------------------------------------------------
	// 子进程生命周期
	// ------------------------------------------------------------------

	/** 拉起（或复用）助手进程并等到 ready。失败返回 "dead"，下次调用会重试新进程。 */
	private ensureChild(run?: { provider?: string; modelId?: string }): Promise<"ready" | "dead"> {
		if (this.disposed) return Promise.resolve("dead");
		const launch = this.resolveLaunch(run);
		if (!launch.ok) {
			this.logger?.warn(`增强助手启动参数解析失败：${launch.reason}${launch.detail ? `（${launch.detail}）` : ""}`);
			return Promise.resolve("dead");
		}
		const key = launchKey(launch);
		if (this.child && this.childReady && this.childKey === key) return this.childReady;
		// 启动参数（代理模式/地址、pi 入口、node）变了：旧进程的 env 已失效，杀掉重拉。
		// 常驻进程不重建就会让用户「改了代理设置却还是旧出口」。
		if (this.child) this.killChild("launch-changed");
		// sdkEntry 必须进日志：助手报「加载失败/卡住」时，第一步就是核对它拿到的是
		// 哪个 node、哪个 SDK 入口（managed 安装的版本指针与手工测试未必同一个）。
		this.logger?.debug(`启动增强助手：${launch.nodeExe} ${launch.helperPath}（SDK: ${launch.sdkEntry}）`);
		const child = this.spawnFn(launch.nodeExe, [launch.helperPath], {
			env: launch.env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		}) as ChildProcessWithoutNullStreams;
		this.child = child;
		this.childKey = key;
		this.stderrTail = [];
		// write 的异步 EPIPE 不会被 try/catch 或 child 的 error 监听捕获。
		// 监听保留到旧进程被回收，身份核对让迟到管道错误只被吸收、不影响新 run。
		child.stdin.on("error", (error: Error) => this.handleChildStdinError(child, error));
		// kill 后 close/stdout 仍可能迟到；必须在消费事件处核对进程身份,
		// 否则旧助手会结算新 run，甚至用旧 ready 跳过新助手的握手。
		child.stdout.on("data", (chunk: Buffer) => {
			if (this.child === child) this.consumeStdout(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			if (this.child !== child) return;
			const line = chunk.toString("utf8").trim();
			if (line) this.stderrTail.push(line);
			if (this.stderrTail.length > 10) this.stderrTail.shift();
		});
		// error/close 都把本进程标记为不可用：下次调用 ensureChild 走重拉路径。
		child.on("error", (error) => {
			if (this.child !== child) return;
			this.logger?.error(`增强助手进程错误：${error.message}`);
			this.markChildDead("spawn-failed", error.message);
		});
		child.on("close", (code) => {
			if (this.child !== child) return;
			const tail = this.stderrTail.at(-1);
			this.logger?.warn(`增强助手退出（code ${code ?? "null"}）${tail ? `：${tail}` : ""}`);
			this.markChildDead("protocol", `增强助手意外退出（code ${code ?? "null"}）${tail ? `：${tail}` : ""}`);
		});
		const bootStartedAt = Date.now();
		const ready = new Promise<"ready" | "dead">((resolveReady) => {
			// 同一次 spawn 只能有一个终局：超时与 ready 可能同拍到达，重复 resolve 会
			// 让后到的 ready 又去写已经判死的进程（首帧发不出去，UI 侧表现为无响应）。
			let settled = false;
			const bootTimer = setTimeout(() => {
				// 定时器阶段先于 poll 阶段：主进程事件循环被占用（大 JSON 解析、同步扫描）时，
				// 子进程早已写出的 ready 会排在管道里还没被读走。直接在此判死会杀掉一个
				// 已经握手的助手，并把它的 ready 丢掉——退一个事件循环回合再判，先让待读
				// 的 stdout 走完（issue #341 的 code null + stderr 已过 ready 就是这个形状）。
				setImmediate(() => {
					if (settled) return;
					settled = true;
					const elapsed = Date.now() - bootStartedAt;
					const tail = this.stderrTail.length ? `；stderr: ${this.stderrTail.join(" | ").replace(/\s*\n\s*/g, " | ")}` : "；子进程无任何 stderr 输出";
					this.logger?.warn(`增强助手 boot 超时（${elapsed}ms/${Math.round(this.bootTimeoutMs / 1000)}s）${tail}`);
					resolveReady("dead");
					this.killChild("boot-timeout");
				});
			}, this.bootTimeoutMs);
			this.notifyReady = () => {
				if (settled) return;
				settled = true;
				clearTimeout(bootTimer);
				resolveReady("ready");
			};
			this.notifyDead = () => {
				if (settled) return;
				settled = true;
				clearTimeout(bootTimer);
				resolveReady("dead");
			};
		});
		this.childReady = ready;
		return ready;
	}

	/** 清空当前进程引用并唤醒 boot 等待者；返回原引用供 kill，可安全重复调用。 */
	private teardownChild(): ChildProcessWithoutNullStreams | null {
		const child = this.child;
		this.child = null;
		this.childKey = null;
		this.childReady = null;
		// 半帧/半字符只属于原进程，不能与重拉助手的第一条 ready 拼接。
		this.buffer = "";
		this.decoder = new StringDecoder("utf8");
		this.notifyDead();
		return child;
	}

	/** 结束当前进程；close/error 分支负责后续结算与状态复位。 */
	private killChild(reason: string): void {
		const child = this.teardownChild();
		if (!child) return;
		this.logger?.debug(`停止增强助手（${reason}）`);
		try {
			child.kill();
		} catch {
			// 进程已死时的 kill 抛错可以忽略；close 监听负责收尾。
		}
	}

	/** 同步写入异常和异步管道错误共用收尾；旧进程的迟到错误只吸收。 */
	private handleChildStdinError(child: ChildProcessWithoutNullStreams, error: unknown): string | undefined {
		if (this.child !== child) return undefined;
		const message = `增强助手输入管道错误：${getErrorMessage(error)}`;
		this.logger?.error(message);
		this.killChild("stdin-error");
		this.settleActive("protocol", message);
		return message;
	}

	/** 把当前进程标为不可用并结算进行中的 run（进程自行退出路径）。 */
	private markChildDead(errorKind: EnhanceErrorKind, message: string): void {
		this.teardownChild();
		this.settleActive(errorKind, message);
	}

	// ------------------------------------------------------------------
	// 消息泵
	// ------------------------------------------------------------------

	private consumeStdout(chunk: Buffer): void {
		this.buffer += this.decoder.write(chunk);
		if (this.buffer.length > MAX_ENHANCE_HOST_LINE_CHARS) {
			const dropped = this.buffer.length;
			this.buffer = "";
			this.logger?.error(`增强助手 stdout 行缓冲溢出：丢弃 ${dropped} 字节无换行输出`);
			this.killChild("protocol");
			this.settleActive("protocol", "增强助手 stdout 行缓冲溢出");
			return;
		}
		for (;;) {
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
					this.logger?.error(`增强助手协议版本不匹配：助手=${String(record.protocolVersion)} 宿主=${PI_ENHANCE_PROTOCOL_VERSION}`);
					this.killChild("protocol-version");
					this.settleActive("protocol", `增强助手协议版本不匹配（${String(record.protocolVersion)}）`);
					return;
				}
				this.notifyReady();
				return;
			}
			case "fatal": {
				this.logger?.error(`增强助手致命错误（${record.stage ?? "unknown"}）：${record.message ?? ""}`);
				this.killChild("fatal");
				this.settleActive("sdk-unavailable", record.message ?? "增强助手启动失败");
				return;
			}
			default:
				break;
		}
		// run 记录：只认当前 activeRun 的 id，旧 run 的迟到记录直接丢弃。
		const run = this.activeRun;
		if (!run || record.id !== run.id) return;
		switch (record.type) {
			case "started":
				// 受理时已本地确认，无需处理；保留分支以显式忽略。
				break;
			case "delta":
				if (typeof record.text === "string" && record.text.length > 0) run.callbacks.onDelta(record.text);
				break;
			case "done":
				clearTimeout(run.timer);
				this.activeRun = null;
				run.callbacks.onDone(typeof record.text === "string" ? record.text : "");
				break;
			case "error": {
				clearTimeout(run.timer);
				this.activeRun = null;
				const kind = mapHostErrorKind(record.errorKind, "protocol");
				if (kind === "aborted") run.callbacks.onAborted();
				else run.callbacks.onError(kind, record.message ?? SETTLE_FALLBACK_MESSAGE[kind] ?? "增强请求失败");
				break;
			}
		}
	}

	// ------------------------------------------------------------------
	// 基础设施
	// ------------------------------------------------------------------

	private sendToHelper(message: unknown): { ok: true } | { ok: false; message: string } {
		const child = this.child;
		if (!child) return { ok: false, message: "增强助手未运行，请重试" };
		try {
			child.stdin.write(`${JSON.stringify(message)}\n`);
			// 测试替身或某些 Writable 实现可能在 write() 内同步发出 error；
			// 此时监听器已清空当前 child，不能把它当作成功写入。
			if (this.child !== child) return { ok: false, message: "增强助手输入管道已关闭，请重试" };
			return { ok: true };
		} catch (error) {
			// Writable 也可能同步抛错；不能只等待未来的 close，否则当前 run 会一直
			// 占着 activeRun 到超时，且 boot 阶段的受理者会拿到一个假成功。
			return { ok: false, message: this.handleChildStdinError(child, error) ?? "增强助手输入管道已关闭，请重试" };
		}
	}

	/**
	 * 本地结算当前 run（不动助手进程）。被新 run 取代 / cancel / dispose /
	 * 进程死亡时用：助手侧旧 run 的迟到记录会因 id 不匹配被丢弃，不会二次回调。
	 */
	private settleActive(errorKind: EnhanceErrorKind, message?: string): void {
		const run = this.activeRun;
		if (!run) return;
		clearTimeout(run.timer);
		this.activeRun = null;
		// 首帧写入失败时，受理方还会收到同步的 ok:false；不能再异步发一个
		// error 回调，避免 IPC 同时发布 error 和受理失败两条终态。
		if (!run.accepted) return;
		if (errorKind === "aborted" && !message) run.callbacks.onAborted();
		else run.callbacks.onError(errorKind, message ?? SETTLE_FALLBACK_MESSAGE[errorKind] ?? "增强请求失败");
	}
}
