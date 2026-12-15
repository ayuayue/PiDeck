/**
 * 内存基准的纯计算部分：采样序列汇总与双门槛判定。
 *
 * 单独成文件是为了能在 tests/memoryBenchmarkReport.test.mjs 里用 TypeScript 转译后
 * 直接跑行为断言（e2e/*.ts 不进 npm run typecheck）。这里不放任何 fs/process 依赖。
 *
 * 口径（与 docs/memory-optimization.md 一致）：
 * - Linux 主门禁 = 进程树 smaps_rollup PSS 求和；原始 RSS 只作为 legacy 信息列，
 *   仍用同一阈值判定，但不替换 PSS 结果。
 * - Windows 主门禁 = WorkingSetSize 求和（共享页可能重复计数）。
 * - macOS 主门禁 = RSS 求和（共享页可能重复计数）。
 */

import type { RendererBuildEvidence } from "./renderer-build-freshness";
import type { SamplingMetadata } from "./process-sampling";

export type GateMetric = "pss" | "workingset" | "rss";

export type ProgressStatus = "running" | "failed" | "completed";

/** 长测进度只维护峰值/计数，不保留采样序列，避免 72 小时 soak 每次 checkpoint 全量排序。 */
export type ProgressPeaks = {
	samples: number;
	peakWorkingSetBytes: number;
	peakRssBytes: number;
	peakPrivateBytes: number;
	peakProcessCount: number;
	peakExternalCount: number;
	lastWorkingSetBytes: number;
	lastRssBytes: number;
};

export function createProgressPeaks(): ProgressPeaks {
	return {
		samples: 0,
		peakWorkingSetBytes: 0,
		peakRssBytes: 0,
		peakPrivateBytes: 0,
		peakProcessCount: 0,
		peakExternalCount: 0,
		lastWorkingSetBytes: 0,
		lastRssBytes: 0,
	};
}

/** O(1) 增量更新；传入行只读，不进入任何序列。 */
export function recordProgressPeak(peaks: ProgressPeaks, row: SampleSeriesRow): ProgressPeaks {
	peaks.samples += 1;
	peaks.peakWorkingSetBytes = Math.max(peaks.peakWorkingSetBytes, row.workingSetBytes);
	peaks.peakRssBytes = Math.max(peaks.peakRssBytes, row.rssBytes);
	peaks.peakPrivateBytes = Math.max(peaks.peakPrivateBytes, row.privateBytes);
	peaks.peakProcessCount = Math.max(peaks.peakProcessCount, row.processCount);
	peaks.peakExternalCount = Math.max(peaks.peakExternalCount, row.externalProcessCount);
	peaks.lastWorkingSetBytes = row.workingSetBytes;
	peaks.lastRssBytes = row.rssBytes;
	return peaks;
}

export type ProgressCheckpointMeta = {
	label: string;
	status: ProgressStatus;
	startedAt: string;
	/** 由调用方传入当前时间，便于测试固定时钟。 */
	now: number;
	platform: string;
	versions: Record<string, string>;
	outMtime: string | null;
	configuredMinutes: number;
	completedSwitches: number;
	completedLoops: number;
	gateBasis: GateMetric;
	idleTargetMiB: number;
	activeTargetMiB: number;
	pageErrors: string[];
	/** 进程表读取的重试 / 漏采 / 时间缺口；有缺口时验收必须看得到。 */
	sampling?: SamplingMetadata;
	/** 本地 out/renderer 的只读预检证据；packaged 运行时为 packaged-skipped。 */
	rendererBundle?: RendererBuildEvidence;
	finalReportPath?: string;
	error?: string;
};

export type ProgressCheckpoint = {
	kind: "pideck-memory-benchmark-progress";
	version: 1;
	label: string;
	status: ProgressStatus;
	/** running/failed 一律是 incomplete，不能当作最终通过。 */
	verdict: "incomplete" | "final";
	incomplete: boolean;
	note: string;
	startedAt: string;
	updatedAt: string;
	elapsedSec: number;
	elapsedMinutes: number;
	platform: string;
	versions: Record<string, string>;
	outMtime: string | null;
	configuredMinutes: number;
	completedSwitches: number;
	completedLoops: number;
	gateBasis: GateMetric;
	samples: number;
	peakWorkingSetMiB: number;
	peakRssMiB: number;
	peakPrivateMiB: number;
	peakProcessCount: number;
	peakExternalCount: number;
	lastWorkingSetMiB: number;
	lastRssMiB: number;
	budget: { idleMiB: number; activeMiB: number };
	pageErrors: string[];
	sampling?: SamplingMetadata;
	rendererBundle?: RendererBuildEvidence;
	finalReportPath?: string;
	error?: string;
};

export function buildProgressCheckpoint(meta: ProgressCheckpointMeta, peaks: ProgressPeaks): ProgressCheckpoint {
	const startedMs = Date.parse(meta.startedAt);
	const elapsedMs = Number.isFinite(startedMs) ? Math.max(0, meta.now - startedMs) : 0;
	const incomplete = meta.status !== "completed";
	return {
		kind: "pideck-memory-benchmark-progress",
		version: 1,
		label: meta.label,
		status: meta.status,
		verdict: incomplete ? "incomplete" : "final",
		incomplete,
		note: incomplete ? "Progress checkpoint only: the soak is still running or was interrupted. NOT a final pass; only status=completed with finalReportPath carries the authoritative gates." : "Soak finished; the authoritative per-phase gates and checks are in finalReportPath.",
		startedAt: meta.startedAt,
		updatedAt: new Date(meta.now).toISOString(),
		elapsedSec: round(elapsedMs / 1000, 1),
		elapsedMinutes: round(elapsedMs / 60_000, 1),
		platform: meta.platform,
		versions: meta.versions,
		outMtime: meta.outMtime,
		configuredMinutes: meta.configuredMinutes,
		completedSwitches: meta.completedSwitches,
		completedLoops: meta.completedLoops,
		gateBasis: meta.gateBasis,
		samples: peaks.samples,
		peakWorkingSetMiB: mib(peaks.peakWorkingSetBytes),
		peakRssMiB: mib(peaks.peakRssBytes),
		peakPrivateMiB: mib(peaks.peakPrivateBytes),
		peakProcessCount: peaks.peakProcessCount,
		peakExternalCount: peaks.peakExternalCount,
		lastWorkingSetMiB: mib(peaks.lastWorkingSetBytes),
		lastRssMiB: mib(peaks.lastRssBytes),
		budget: { idleMiB: meta.idleTargetMiB, activeMiB: meta.activeTargetMiB },
		pageErrors: meta.pageErrors,
		...(meta.sampling ? { sampling: meta.sampling } : {}),
		...(meta.rendererBundle ? { rendererBundle: meta.rendererBundle } : {}),
		...(meta.finalReportPath ? { finalReportPath: meta.finalReportPath } : {}),
		...(meta.error ? { error: meta.error } : {}),
	};
}

export type SampleSeriesRow = {
	/** Linux=PSS 求和，Windows=WorkingSetSize 求和，macOS=RSS 求和。 */
	workingSetBytes: number;
	/** 原始 RSS 求和；Linux 上是未做共享页分摊的 legacy 口径。 */
	rssBytes: number;
	privateBytes: number;
	processCount: number;
	externalProcessCount: number;
	externalNodeCount: number;
};

export type PhaseSummary = {
	samples: number;
	workingSetMiB: { min: number; median: number; max: number; last: number };
	rssMiB: { min: number; median: number; max: number; last: number };
	privateMiB: { median: number; max: number };
	maxProcessCount: number;
	maxExternalCount: number;
	maxExternalNodeCount: number;
};

export type PhaseGate = {
	primary: {
		metric: GateMetric;
		peakMiB: number;
		targetMiB: number;
		pass: boolean;
	};
	legacyRss: { peakMiB: number; targetMiB: number; pass: boolean };
};

const MIB = 1024 * 1024;

function round(value: number, digits = 1): number {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}

export function mib(bytes: number): number {
	return round(bytes / MIB, 1);
}

export function gateBasisFor(platform: string): GateMetric {
	if (platform === "linux") return "pss";
	if (platform === "darwin") return "rss";
	return "workingset";
}

function sorted(values: number[]): number[] {
	return [...values].sort((a, b) => a - b);
}

function mid(list: number[]): number {
	if (list.length === 0) return 0;
	return list[Math.floor((list.length - 1) / 2)];
}

export function summarizeSeries(rows: SampleSeriesRow[]): PhaseSummary {
	const workingSet = sorted(rows.map((row) => row.workingSetBytes));
	const rss = sorted(rows.map((row) => row.rssBytes));
	const privateBytes = sorted(rows.map((row) => row.privateBytes));
	return {
		samples: rows.length,
		workingSetMiB: {
			min: mib(workingSet[0] ?? 0),
			median: mib(mid(workingSet)),
			max: mib(workingSet.at(-1) ?? 0),
			last: mib(rows.at(-1)?.workingSetBytes ?? 0),
		},
		rssMiB: {
			min: mib(rss[0] ?? 0),
			median: mib(mid(rss)),
			max: mib(rss.at(-1) ?? 0),
			last: mib(rows.at(-1)?.rssBytes ?? 0),
		},
		privateMiB: {
			median: mib(mid(privateBytes)),
			max: mib(privateBytes.at(-1) ?? 0),
		},
		maxProcessCount: rows.reduce((max, row) => Math.max(max, row.processCount), 0),
		maxExternalCount: rows.reduce((max, row) => Math.max(max, row.externalProcessCount), 0),
		maxExternalNodeCount: rows.reduce((max, row) => Math.max(max, row.externalNodeCount), 0),
	};
}

/**
 * 阶段取序列最大值判定。legacyRss 与 primary 使用同一 target，仅用于保留旧 RSS 门槛的
 * 可见结果；Linux 上 PSS 才是主门禁，调用方不得把两者合并或互相替代。
 */
export function evaluatePhaseGate(rows: SampleSeriesRow[], targetMiB: number, platform: string): PhaseGate {
	const targetBytes = targetMiB * MIB;
	const peakWorkingSet = rows.reduce((max, row) => Math.max(max, row.workingSetBytes), 0);
	const peakRss = rows.reduce((max, row) => Math.max(max, row.rssBytes), 0);
	const metric = gateBasisFor(platform);
	// macOS 的 workingSetBytes 本来就来自 ps RSS；按声明口径取 RSS，避免读者误解。
	const primaryPeak = metric === "rss" ? peakRss : peakWorkingSet;
	// 没有采样就无法证明达标，不能按 0 字节放行。
	const sampled = rows.length > 0;
	return {
		primary: {
			metric,
			peakMiB: mib(primaryPeak),
			targetMiB,
			pass: sampled && primaryPeak < targetBytes,
		},
		legacyRss: {
			peakMiB: mib(peakRss),
			targetMiB,
			pass: sampled && peakRss < targetBytes,
		},
	};
}
