/**
 * 提示词增强的宿主侧服务。
 *
 * 职责：把一次一次性补全请求交给共享侧车进程池（`EnhanceHostPool`，运行
 * `resources/pi-enhance-host.mjs`），维护当前消费方独立的单飞道（新 run 打断本道旧 run，
 * 绝不打断共享池里其它命名空间的 run），保证每次 run 的回调（delta/done/aborted/error）
 * 恰好结算一次。
 *
 * 生命周期纪律（本文件是本消费方清理路径的唯一归属地）：
 * - 新 run 到来时先取消本道旧 run 并本地结算（回调 onAborted），再发 complete；
 *   受理路径经 acceptChain 串行化，避免两次点击在 boot 等待窗口内交错双跑；
 * - cancel 会作废尚未登记 activeRun 的排队/boot 请求（取消代数核对）；
 * - run 超时 / 助手退出 / spawn 失败 / dispose 都会结算 activeRun；
 * - 注入共享 `pool` 时按 lane 引用计数回收，最后一个消费方 dispose 时才杀进程。
 */

import type { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { EnhanceErrorKind, EnhanceRunInput } from "../../../shared/types/enhance";
import type { AgentThinkingLevel } from "../../../shared/types/agentProfile";
import { DEFAULT_ENHANCE_SYSTEM_PROMPT } from "../../../shared/enhanceSystemPrompt";
import type { PiAuthHostLaunch, PiAuthHostLaunchFailureReason } from "../auth/piAuthHostLaunch";
import { DEFAULT_ENHANCE_BOOT_TIMEOUT_MS, EnhanceHostPool, MAX_ENHANCE_HOST_LINE_CHARS, PI_ENHANCE_HOST_FILENAME, PI_ENHANCE_PROTOCOL_VERSION, buildEnhanceHostArgs, type EnhanceLogger, type EnhanceHostWorker } from "./EnhanceHostPool";

export { EnhanceHostPool, MAX_ENHANCE_HOST_LINE_CHARS, PI_ENHANCE_HOST_FILENAME, PI_ENHANCE_PROTOCOL_VERSION, buildEnhanceHostArgs };
export type { EnhanceLogger };

/**
 * 单次增强的上限：模型首 token 在慢供应商/推理档上可能要几十秒，完整改写
 * 千字草稿也就一两分钟；5 分钟足够宽，同时保证请求不会无限期挂着。
 */
const DEFAULT_RUN_TIMEOUT_MS = 5 * 60_000;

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
 * 永远只能传 agentId（见 shared/types/agentProfile.ts）。缺省不传 = 内置增强模板。
 */
export type EnhanceServiceRunInput = EnhanceRunInput & { systemPrompt?: string; purpose?: "suggest"; thinkingLevel?: AgentThinkingLevel };

export type EnhanceAcceptResult = { ok: true; runId: string } | { ok: false; errorKind: EnhanceErrorKind; message: string };

export type EnhancePromptServiceOptions = {
	/**
	 * 由装配层注入：需要 app 路径、settings 与 PiLocator，服务本身不碰 electron。
	 * 入参是本次要用的模型：常驻进程的 env（代理）在 spawn 时固定，
	 * 每次受理时现求值，指纹变了池子会重建（忙旧进程转 draining）。
	 */
	resolveLaunch: (run?: { provider?: string; modelId?: string }) => PiAuthHostLaunch;
	/**
	 * 现求值用户自定义的增强模板（装配层从 settings 读取）。只在调用方未显式提供
	 * systemPrompt 时生效：智能体市场 / 输入预测 / 记忆学习 / 技能沉淀各自带主进程角色设定，
	 * 不能因为用户改了增强模板就被换掉。
	 */
	resolveSystemPrompt?: () => string | undefined;
	logger?: EnhanceLogger;
	/** 可选共享侧车进程池；缺省时为本实例自建独占池（兼容单测与独立调用）。 */
	pool?: EnhanceHostPool;
	/** 便于单测替换 spawn；仅在未注入 `pool` 时生效。 */
	spawnFn?: typeof spawn;
	/** 超时可覆盖：单测用它缩短等待，生产默认常驻（`idleExit: 0`）。 */
	timeouts?: { boot?: number; run?: number; idleExit?: number };
};

/** 本地结算时各错误分类的默认详情；不覆盖助手/调用方给出的具体原因。 */
const SETTLE_FALLBACK_MESSAGE: Partial<Record<EnhanceErrorKind, string>> = {
	timeout: "增强请求超时，已自动停止",
	protocol: "增强请求失败",
	"model-error": "模型返回错误",
};

type ActiveRun = {
	id: string;
	worker: EnhanceHostWorker;
	callbacks: EnhanceRunCallbacks;
	timer: NodeJS.Timeout;
	accepted: boolean;
};

export class EnhancePromptService {
	private readonly resolveLaunch: (run?: { provider?: string; modelId?: string }) => PiAuthHostLaunch;
	private readonly resolveSystemPrompt?: () => string | undefined;
	private readonly logger?: EnhanceLogger;
	private readonly pool: EnhanceHostPool;
	private readonly laneId: symbol;
	private readonly runTimeoutMs: number;

	private disposed = false;
	private activeRun: ActiveRun | null = null;
	/** 受理路径互斥：同一时刻只有一次 enhance() 在走 settle→boot→write 序列。 */
	private acceptChain: Promise<unknown> = Promise.resolve();
	/** cancel 也要作废尚未登记 activeRun 的排队/boot 请求，避免切会话后晚发模型调用。 */
	private cancelGeneration = 0;

	constructor(options: EnhancePromptServiceOptions) {
		this.resolveLaunch = options.resolveLaunch;
		this.resolveSystemPrompt = options.resolveSystemPrompt;
		this.logger = options.logger;
		this.runTimeoutMs = options.timeouts?.run ?? DEFAULT_RUN_TIMEOUT_MS;
		this.pool =
			options.pool ??
			new EnhanceHostPool({
				spawnFn: options.spawnFn,
				bootTimeoutMs: options.timeouts?.boot ?? DEFAULT_ENHANCE_BOOT_TIMEOUT_MS,
				idleExitMs: options.timeouts?.idleExit ?? 0,
				logger: options.logger,
			});
		this.laneId = this.pool.registerLane();
	}

	/**
	 * 发起一次增强。受理成功后，终态一律通过回调送达（done/aborted/error 各恰好
	 * 一次）；受理失败（通道起不来）同步返回错误。
	 */
	enhance(input: EnhanceServiceRunInput, callbacks: EnhanceRunCallbacks): Promise<EnhanceAcceptResult> {
		if (this.disposed) return Promise.resolve({ ok: false, errorKind: "sdk-unavailable", message: "提示词增强服务已停止" });
		const cancelGeneration = this.cancelGeneration;
		const accepted = this.acceptChain.then(
			() => this.acceptRun(input, callbacks, cancelGeneration),
			() => this.acceptRun(input, callbacks, cancelGeneration),
		);
		this.acceptChain = accepted.then(
			() => undefined,
			() => undefined,
		);
		return accepted;
	}

	/** 取消本消费方的活动 run 以及已经提交、尚在排队或等待 boot 的请求。 */
	cancel(): void {
		this.cancelGeneration += 1;
		this.cancelActiveRun();
	}

	/** 应用退出时由装配层调用；结算本道并归还共享池引用。 */
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.cancelGeneration += 1;
		this.cancelActiveRun();
		this.pool.unregisterLane(this.laneId);
	}

	// ------------------------------------------------------------------
	// 受理与结算
	// ------------------------------------------------------------------

	/** 串行化的受理实现：打断本道旧 run → 获取共享 worker → 登记 run → 下发。 */
	private async acceptRun(input: EnhanceServiceRunInput, callbacks: EnhanceRunCallbacks, cancelGeneration: number): Promise<EnhanceAcceptResult> {
		if (cancelGeneration !== this.cancelGeneration) return { ok: false, errorKind: "aborted", message: "增强请求已取消" };
		// 先停掉助手侧本道旧模型流，再本地结算；替换活动 run 不作废其它已排队的受理请求。
		this.cancelActiveRun();
		const launch = this.resolveLaunch({ provider: input.provider, modelId: input.modelId });
		if (!launch.ok) {
			this.logger?.warn(`增强助手启动参数解析失败：${launch.reason as PiAuthHostLaunchFailureReason}${launch.detail ? `（${launch.detail}）` : ""}`);
			return { ok: false, errorKind: "sdk-unavailable", message: "增强助手启动失败，请重试" };
		}
		const worker = await this.pool.acquire(launch, this.logger);
		try {
			// 冷启动可等待数秒；期间的取消必须在产生模型请求前生效，不能等 runId 返回后撤回。
			if (cancelGeneration !== this.cancelGeneration) return { ok: false, errorKind: "aborted", message: "增强请求已取消" };
			if (!worker || worker.isDead()) {
				return { ok: false, errorKind: "sdk-unavailable", message: "增强助手启动失败，请重试" };
			}
			const runId = randomUUID();
			// 先登记 activeRun 和定时器，再写 complete：Writable 可能在 write() 内同步触发 error。
			const timer = setTimeout(() => {
				this.logger?.warn(`增强请求超时（${Math.round(this.runTimeoutMs / 1000)}s）：runId=${runId}`);
				worker.send({ cmd: "cancel", id: runId });
				if (this.activeRun?.id === runId) {
					worker.unregisterRun(runId);
					this.settleActive("timeout");
				}
			}, this.runTimeoutMs);
			this.activeRun = { id: runId, worker, callbacks, timer, accepted: false };
			worker.registerRun(runId, {
				onDelta: (text) => {
					if (this.activeRun?.id !== runId) return;
					this.activeRun.callbacks.onDelta(text);
				},
				onDone: (text) => {
					if (this.activeRun?.id !== runId) return;
					const run = this.activeRun;
					clearTimeout(run.timer);
					this.activeRun = null;
					run.callbacks.onDone(text);
				},
				onError: (kind, message) => {
					if (this.activeRun?.id !== runId) return;
					const run = this.activeRun;
					clearTimeout(run.timer);
					this.activeRun = null;
					if (kind === "aborted") run.callbacks.onAborted();
					else run.callbacks.onError(kind, message || SETTLE_FALLBACK_MESSAGE[kind] || "增强请求失败");
				},
				onDead: (kind, message) => {
					if (this.activeRun?.id !== runId) return;
					this.settleActive(kind, message);
				},
			});

			// 优先级：调用方显式角色设定（智能体/预测/记忆/沉淀）> 用户自定义增强模板 > 内置模板。
			const systemPrompt = input.systemPrompt?.trim() || this.resolveSystemPrompt?.()?.trim() || DEFAULT_ENHANCE_SYSTEM_PROMPT;
			const sent = worker.send({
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
				if (this.activeRun?.id === runId) {
					worker.unregisterRun(runId);
					this.settleActive("protocol", sent.message);
				} else {
					clearTimeout(timer);
				}
				return { ok: false, errorKind: "protocol", message: sent.message };
			}
			if (this.activeRun?.id !== runId) {
				clearTimeout(timer);
				return { ok: false, errorKind: "protocol", message: "增强助手输入管道已关闭，请重试" };
			}
			this.activeRun.accepted = true;
			return { ok: true, runId };
		} finally {
			// 在 registerRun 之后才释放 bootWaiter，避免 draining/idle 计时器在空窗期提前退出进程。
			worker?.releaseBootWaiter();
		}
	}

	/** 只结算本道活动 run；先发 cancel，再按仍未死亡的引用本地收口。 */
	private cancelActiveRun(): void {
		const run = this.activeRun;
		if (!run) return;
		run.worker.send({ cmd: "cancel", id: run.id });
		if (this.activeRun?.id === run.id) {
			run.worker.unregisterRun(run.id);
			this.settleActive("aborted");
		}
	}

	/**
	 * 本地结算本道当前 run（不动共享进程）。被新 run 取代 / cancel / dispose /
	 * 进程死亡时用：助手侧旧 run 的迟到记录会因 id 已注销被丢弃，不会二次回调。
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
