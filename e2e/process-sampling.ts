/**
 * 内存基准的进程表采样重试与缺口记账（纯逻辑，无 fs / process / child_process 依赖）。
 *
 * 背景：Windows 72 小时 soak 在 62.8 分钟因 PowerShell CLR HRESULT 0x80004005
 * （Get-CimInstance 启动失败）整轮终止。这类启动期 exec 故障是暂态的，值得有限重试；
 * 但重试不能伪造数据：
 * - 只重试暂态 exec / parse 失败（超时、CLR/E_FAIL、输出为空/截断/非法 JSON）；
 * - 每次重试都重新执行读取：失败不按 0 计，也不沿用上一次采样冒充新采样；
 * - 重试耗尽仍然失败 = 该次采样漏掉，调用方必须让运行失败，不得跳过；
 * - 重试成功也留下实际时间缺口记录（该时间段没有新样本），验收能看到覆盖不连续。
 *
 * 单独成文件以便 tests/processSampling.test.mjs 通过依赖注入（sleep / now / 读取函数）
 * 直接断言行为；e2e/*.ts 不进 npm run typecheck。
 */

/** 默认重试策略：首次 + 2 次重试，间隔 0.5s / 1s。 */
export const DEFAULT_SAMPLE_RETRY = {
	maxAttempts: 3,
	delaysMs: [500, 1000],
} as const;

/** 时间缺口明细最多保留多少条；72 小时 soak 不能因缺口明细无限增长。 */
export const MAX_RECORDED_GAPS = 50;

const ERROR_TEXT_LIMIT = 300;

/** 进程表输出无法解析（空输出、截断、非法 JSON、缺字段）。按暂态处理并重试。 */
export class ProcessTableParseError extends Error {
	constructor(message: string) {
		super(`进程表输出解析失败：${message}`);
		this.name = "ProcessTableParseError";
	}
}

function errorDetails(error: unknown): { message: string; code?: string; signal?: string } {
	if (error instanceof Error) {
		const record = error as Error & { code?: unknown; signal?: unknown };
		return {
			message: error.message,
			code: typeof record.code === "string" ? record.code : undefined,
			signal: typeof record.signal === "string" ? record.signal : undefined,
		};
	}
	if (error && typeof error === "object") {
		const record = error as { message?: unknown; code?: unknown; signal?: unknown };
		return {
			message: typeof record.message === "string" ? record.message : "unknown error",
			code: typeof record.code === "string" ? record.code : undefined,
			signal: typeof record.signal === "string" ? record.signal : undefined,
		};
	}
	return { message: String(error) };
}

/**
 * execFileSync 的错误消息可能把 UTF-16LE 的 PowerShell 错误按 UTF-8 解码，
 * 字符之间夹 NUL（"C\0L\0R…8\00\00\00\04…"）。去掉控制字符后再判定/展示，
 * 否则同一条 CLR 故障既认不出来，写进报告也不可读。含 \uFFFD 的部分保留，
 * 它是解码损坏的标记，读者需要知道。
 */
function normalizeErrorText(text: string): string {
	return text
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

/** 截断到固定长度，避免把整段命令/输出写进检查点。 */
export function describeError(error: unknown, limit = ERROR_TEXT_LIMIT): string {
	const details = errorDetails(error);
	const text = normalizeErrorText(details.message) || "unknown error";
	return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

const TRANSIENT_CODES = new Set(["ETIMEDOUT", "EAGAIN", "EBUSY", "EPIPE", "EINTR"]);

// CLR / E_FAIL / 0x80004005 是本次 72h 中断的原始签名；spawn 超时由 code 或 signal 覆盖。
const TRANSIENT_MESSAGE_PATTERN = /(80004005|HRESULT|E_FAIL|\bCLR\b|ETIMEDOUT|EAGAIN|EBUSY|EINTR)/i;

/**
 * 只有暂态 exec / parse 失败才值得重试；ENOENT、EACCES、ENOBUFS 输出过大等
 * 重试也不会变好，必须立刻明确失败。
 */
export function isTransientProcessSampleError(error: unknown): boolean {
	if (error instanceof ProcessTableParseError) return true;
	const details = errorDetails(error);
	const code = details.code?.toUpperCase();
	if (code && TRANSIENT_CODES.has(code)) return true;
	// execFileSync 被 timeout 杀掉时带 signal；子进程崩溃同样可能带 signal。
	if (details.signal) return true;
	return TRANSIENT_MESSAGE_PATTERN.test(normalizeErrorText(details.message));
}

export type ProcessTableReadErrorInit = {
	label?: string;
	attempts: number;
	transient: boolean;
	startedAt: number;
	failedAt: number;
	delaysMs: readonly number[];
	cause: unknown;
};

/** 采样读取失败（重试耗尽或非暂态错误）。携带重试与时间信息，供缺口记账使用。 */
export class ProcessTableReadError extends Error {
	readonly label?: string;
	readonly attempts: number;
	readonly transient: boolean;
	readonly startedAt: number;
	readonly failedAt: number;
	readonly delaysMs: number[];
	readonly causeMessage: string;

	constructor(init: ProcessTableReadErrorInit) {
		const causeMessage = describeError(init.cause);
		const scope = init.label ? `[${init.label}] ` : "";
		const attemptText = init.transient ? `尝试 ${init.attempts} 次后仍失败` : "非暂态错误，未重试";
		super(`${scope}进程表采样失败（${attemptText}）：${causeMessage}`, { cause: init.cause });
		this.name = "ProcessTableReadError";
		this.label = init.label;
		this.attempts = init.attempts;
		this.transient = init.transient;
		this.startedAt = init.startedAt;
		this.failedAt = init.failedAt;
		this.delaysMs = [...init.delaysMs];
		this.causeMessage = causeMessage;
	}
}

export type ReadWithRetryOptions = {
	label?: string;
	maxAttempts?: number;
	/** 第 n 次重试前等待的毫秒数；少于重试次数时重复最后一项。 */
	delaysMs?: readonly number[];
	/** 测试注入：默认 setTimeout。 */
	sleep?: (ms: number) => Promise<void>;
	/** 测试注入：默认 Date.now。 */
	now?: () => number;
	isTransient?: (error: unknown) => boolean;
	onRetry?: (event: RetryEvent) => void;
};

export type RetryEvent = {
	/** 刚刚失败的是第几次尝试（1 起）。 */
	attempt: number;
	maxAttempts: number;
	delayMs: number;
	error: string;
	startedAt: number;
	failedAt: number;
};

export type SampleReadOutcome<T> = {
	value: T;
	attempts: number;
	retries: number;
	delaysMs: number[];
	startedAt: number;
	finishedAt: number;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 有限重试读取：成功时返回真实读取结果与尝试次数；失败时抛 ProcessTableReadError。
 * 绝不返回缓存值或 0 —— 每次尝试都重新调用 read()。
 */
export async function readWithRetry<T>(read: () => T | Promise<T>, options: ReadWithRetryOptions = {}): Promise<SampleReadOutcome<T>> {
	const maxAttempts = Math.max(1, Math.trunc(options.maxAttempts ?? DEFAULT_SAMPLE_RETRY.maxAttempts));
	const delaysMs = (options.delaysMs ?? DEFAULT_SAMPLE_RETRY.delaysMs).map((delay) => Math.max(0, delay));
	const sleep = options.sleep ?? defaultSleep;
	const now = options.now ?? (() => Date.now());
	const isTransient = options.isTransient ?? isTransientProcessSampleError;
	const startedAt = now();
	const usedDelaysMs: number[] = [];

	for (let attempt = 1; ; attempt += 1) {
		try {
			const value = await read();
			return { value, attempts: attempt, retries: attempt - 1, delaysMs: usedDelaysMs, startedAt, finishedAt: now() };
		} catch (error) {
			const transient = isTransient(error);
			const delayMs = delaysMs.length > 0 ? delaysMs[Math.min(attempt - 1, delaysMs.length - 1)] : 0;
			if (!transient || attempt >= maxAttempts) {
				throw new ProcessTableReadError({ label: options.label, attempts: attempt, transient, startedAt, failedAt: now(), delaysMs: usedDelaysMs, cause: error });
			}
			usedDelaysMs.push(delayMs);
			options.onRetry?.({ attempt, maxAttempts, delayMs, error: describeError(error), startedAt, failedAt: now() });
			await sleep(delayMs);
		}
	}
}

export type WindowsProcessRow = {
	ProcessId: number;
	ParentProcessId: number;
	Name: string;
	WorkingSetSize: number;
	PrivatePageCount: number;
	CommandLine: string | null;
};

/**
 * 解析 Get-CimInstance | ConvertTo-Json 的输出（单个对象或数组）。空输出、非法 JSON、
 * 空数组、非法 pid 都抛 ProcessTableParseError，交给 readWithRetry 判定是否重试。
 */
export function parseWindowsProcessTableOutput(raw: string): WindowsProcessRow[] {
	const text = raw.replace(/^\uFEFF/, "").trim();
	if (text.length === 0) throw new ProcessTableParseError("PowerShell 未返回输出");
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		throw new ProcessTableParseError(`输出不是合法 JSON（${describeError(error, 120)}）`);
	}
	const list = Array.isArray(parsed) ? parsed : [parsed];
	if (list.length === 0) throw new ProcessTableParseError("进程表为空");
	return list.map((entry, index) => {
		if (!entry || typeof entry !== "object") throw new ProcessTableParseError(`第 ${index + 1} 行不是对象`);
		const row = entry as Record<string, unknown>;
		const pid = Number(row.ProcessId);
		const parentPid = Number(row.ParentProcessId);
		// Windows 的 System Idle Process 合法使用 PID 0；保留整表，由子树选择排除无关行。
		if (!Number.isInteger(pid) || pid < 0) throw new ProcessTableParseError(`第 ${index + 1} 行 ProcessId 非法：${String(row.ProcessId)}`);
		if (!Number.isFinite(parentPid) || parentPid < 0) throw new ProcessTableParseError(`第 ${index + 1} 行 ParentProcessId 非法：${String(row.ParentProcessId)}`);
		return {
			ProcessId: pid,
			ParentProcessId: parentPid,
			Name: String(row.Name ?? ""),
			WorkingSetSize: Number(row.WorkingSetSize ?? 0),
			PrivatePageCount: Number(row.PrivatePageCount ?? 0),
			CommandLine: typeof row.CommandLine === "string" ? row.CommandLine : null,
		};
	});
}

export type SamplingGap = {
	label: string;
	startedAt: string;
	endedAt: string;
	durationMs: number;
	attempts: number;
	/** true = 重试后拿到样本（数据完整但该时段没有新样本）；false = 漏采。 */
	recovered: boolean;
	reason: string;
};

export type SamplingStats = {
	policy: { maxAttempts: number; delaysMs: number[] };
	samplesRequested: number;
	samplesCaptured: number;
	samplesMissed: number;
	retries: number;
	retriedSamples: number;
	maxAttemptsUsed: number;
	gaps: SamplingGap[];
	gapsOmitted: number;
	totalGapMs: number;
	maxGapMs: number;
};

export function createSamplingStats(policy: { maxAttempts: number; delaysMs: readonly number[] } = DEFAULT_SAMPLE_RETRY): SamplingStats {
	return {
		policy: { maxAttempts: policy.maxAttempts, delaysMs: [...policy.delaysMs] },
		samplesRequested: 0,
		samplesCaptured: 0,
		samplesMissed: 0,
		retries: 0,
		retriedSamples: 0,
		maxAttemptsUsed: 0,
		gaps: [],
		gapsOmitted: 0,
		totalGapMs: 0,
		maxGapMs: 0,
	};
}

const iso = (ms: number) => new Date(ms).toISOString();

function pushGap(stats: SamplingStats, gap: SamplingGap): void {
	if (stats.gaps.length < MAX_RECORDED_GAPS) stats.gaps.push(gap);
	else stats.gapsOmitted += 1;
	stats.totalGapMs += gap.durationMs;
	stats.maxGapMs = Math.max(stats.maxGapMs, gap.durationMs);
}

/** 记录一次成功的采样读取；重试过就同时记一条 recovered 时间缺口。 */
export function recordSampleRead(stats: SamplingStats, label: string, outcome: SampleReadOutcome<unknown>): SamplingGap | undefined {
	stats.samplesRequested += 1;
	stats.samplesCaptured += 1;
	stats.maxAttemptsUsed = Math.max(stats.maxAttemptsUsed, outcome.attempts);
	if (outcome.retries === 0) return undefined;
	stats.retries += outcome.retries;
	stats.retriedSamples += 1;
	const gap: SamplingGap = {
		label,
		startedAt: iso(outcome.startedAt),
		endedAt: iso(outcome.finishedAt),
		durationMs: Math.max(0, Math.round(outcome.finishedAt - outcome.startedAt)),
		attempts: outcome.attempts,
		recovered: true,
		reason: `进程表读取重试 ${outcome.retries} 次后成功；该时段没有新样本，未按 0 计、未沿用旧值`,
	};
	pushGap(stats, gap);
	return gap;
}

/** 记录一次漏采（重试耗尽或非暂态失败）。调用方随后必须让运行失败。 */
export function recordSampleMiss(stats: SamplingStats, label: string, error: unknown, nowMs: number = Date.now()): SamplingGap {
	const detail = error instanceof ProcessTableReadError ? error : undefined;
	const attempts = detail?.attempts ?? 1;
	const startedAt = detail?.startedAt ?? nowMs;
	const endedAt = detail?.failedAt ?? nowMs;
	stats.samplesRequested += 1;
	stats.samplesMissed += 1;
	stats.retries += Math.max(0, attempts - 1);
	stats.maxAttemptsUsed = Math.max(stats.maxAttemptsUsed, attempts);
	const gap: SamplingGap = {
		label,
		startedAt: iso(startedAt),
		endedAt: iso(endedAt),
		durationMs: Math.max(0, Math.round(endedAt - startedAt)),
		attempts,
		recovered: false,
		reason: describeError(error),
	};
	pushGap(stats, gap);
	return gap;
}

export type SamplingMetadata = {
	/** true = 没有漏采；false = 有样本在重试后仍失败，运行必须按失败处理。 */
	complete: boolean;
	/** true = 所有样本首次读取成功，没有任何重试造成的时间缺口。 */
	continuous: boolean;
	samplesRequested: number;
	samplesCaptured: number;
	samplesMissed: number;
	retries: number;
	retriedSamples: number;
	maxAttemptsUsed: number;
	retryPolicy: { maxAttempts: number; delaysMs: number[] };
	timeGaps: {
		count: number;
		recorded: number;
		omitted: number;
		totalMs: number;
		maxMs: number;
		items: SamplingGap[];
	};
	note: string;
};

/** progress / final report 共用的采样元数据；恒定大小（缺口明细有上限）。 */
export function samplingMetadata(stats: SamplingStats): SamplingMetadata {
	const gapCount = stats.gaps.length + stats.gapsOmitted;
	const missed = stats.samplesMissed;
	const note =
		missed > 0
			? `采样不完整：${missed} 次进程表读取在重试后仍失败，该次采样没有数据（未按 0 处理、未沿用旧值）；运行必须判失败，不能当作有缺口的通过。`
			: gapCount > 0
				? `全部采样均已获得，但有 ${gapCount} 次读取需要重试；timeGaps 记录这些没有新样本的实际时间缺口，验收需知道覆盖不连续。`
				: "所有采样均首次读取成功，无重试、无时间缺口。";
	return {
		complete: missed === 0,
		continuous: missed === 0 && gapCount === 0,
		samplesRequested: stats.samplesRequested,
		samplesCaptured: stats.samplesCaptured,
		samplesMissed: missed,
		retries: stats.retries,
		retriedSamples: stats.retriedSamples,
		maxAttemptsUsed: stats.maxAttemptsUsed,
		retryPolicy: { maxAttempts: stats.policy.maxAttempts, delaysMs: [...stats.policy.delaysMs] },
		timeGaps: {
			count: gapCount,
			recorded: stats.gaps.length,
			omitted: stats.gapsOmitted,
			totalMs: Math.round(stats.totalGapMs),
			maxMs: Math.round(stats.maxGapMs),
			items: stats.gaps.map((gap) => ({ ...gap })),
		},
		note,
	};
}
