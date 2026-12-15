/**
 * Windows / Linux / macOS 进程树驻留内存基准（opt-in）。
 *
 * 目的：用真实 Electron 窗口 + 隔离临时 profile，测「静置 → 多条合成历史会话切换 →
 * 重复循环 → 关闭 Tab + 自动空闲回收」四个阶段的全进程树工作集，并对照 400MiB / 1GiB 目标。
 *
 * 与 performance-audit.spec.ts 的区别：那个只看 app.getAppMetrics()（只覆盖 Electron
 * 进程，不含任意子进程）；这里从 Electron main pid 向下遍历 Windows 进程表，把 node /
 * cmd 等非 Electron 子进程一并计入。工作集是各进程 WorkingSetSize 之和，共享页可能被
 * 重复计数；同时报告 PrivatePageCount 作为交叉校验。
 *
 * 运行（不构建，使用现有 out/）：
 *   PIDECK_MEMORY_BENCHMARK=1 npx playwright test e2e/memory-process-tree-benchmark.spec.ts
 *
 * 可选旋钮：
 *   PIDECK_MEMORY_BENCHMARK_LABEL     报告标签，默认 baseline
 *   PIDECK_MEMORY_BENCHMARK_SESSIONS  合成历史会话数，默认 16（4..32）
 *   PIDECK_MEMORY_BENCHMARK_TURNS     每条会话轮数，默认 40（8..120）
 *   PIDECK_MEMORY_BENCHMARK_LOOPS     切换循环数，默认 3（1..6）
 *   PIDECK_MEMORY_BENCHMARK_SOAK_MINUTES  最低持续切换分钟数，最长 7 天
 *   PIDECK_MEMORY_DIAGNOSTICS=1      每轮附加 DOM 和 JS 堆计数
 *   PIDECK_E2E_WINDOW_MODE=visible    需要观察窗口时用；默认 quiet（屏幕外）
 *
 * 报告写到 .tmp/memory-benchmark/<label>-<timestamp>.json，同时打印到 stdout。
 * 所有数据都在 mkdtemp 的临时项目 + mock-pi 临时 userData 中，不触碰真实会话/设置。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, release as osRelease, totalmem } from "node:os";
import { dirname, join, relative } from "node:path";
import { expect, type ElectronApplication, type Page } from "@playwright/test";
import { test } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";
import type { SeedProject } from "./fixtures";
import { buildProgressCheckpoint, createProgressPeaks, evaluatePhaseGate, gateBasisFor, mib, recordProgressPeak, summarizeSeries, type PhaseSummary, type SampleSeriesRow } from "./memory-benchmark-report";
import { assertRendererBuildFresh, inspectRendererBuild, type RendererBuildEvidence } from "./renderer-build-freshness";
import { collectFallbackExcludedPids, collectTreePids } from "./process-tree";
import { createSamplingStats, isTransientProcessSampleError, ProcessTableParseError, readWithRetry, recordSampleMiss, recordSampleRead, samplingMetadata, type SampleReadOutcome, type SamplingMetadata } from "./process-sampling";
import { collectWindowsProcessTree, isWindowsProcessTableRetryable, WINDOWS_ORPHAN_COVERAGE_NOTE, type WindowsNativeSamplingMetadata } from "./windows-process-table";

const ENABLED = process.env.PIDECK_MEMORY_BENCHMARK === "1";
const IS_WINDOWS = process.platform === "win32";
const SUPPORTED = IS_WINDOWS || process.platform === "linux" || process.platform === "darwin";
const SOAK_MINUTES = intEnv("PIDECK_MEMORY_BENCHMARK_SOAK_MINUTES", 0, 0, 10080);
const IDLE_TARGET_MIB = 400;
const ACTIVE_TARGET_MIB = 1024;

test.skip(!ENABLED, "opt-in: set PIDECK_MEMORY_BENCHMARK=1");
test.skip(!SUPPORTED, "Requires Windows, Linux or macOS");
test.setTimeout((15 + SOAK_MINUTES) * 60_000);

const MIB = 1024 * 1024;

function intEnv(name: string, fallback: number, min: number, max: number): number {
	const parsed = Number.parseInt(process.env[name] ?? "", 10);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(max, Math.max(min, parsed));
}

const SESSION_COUNT = intEnv("PIDECK_MEMORY_BENCHMARK_SESSIONS", 16, 4, 32);
const TURNS = intEnv("PIDECK_MEMORY_BENCHMARK_TURNS", 40, 8, 120);
const LOOPS = intEnv("PIDECK_MEMORY_BENCHMARK_LOOPS", 3, 1, 6);
const LABEL = (process.env.PIDECK_MEMORY_BENCHMARK_LABEL ?? "baseline").replace(/[^\w.-]+/g, "-");
const WINDOW_MODE = process.env.PIDECK_E2E_WINDOW_MODE === "visible" ? "visible" : "quiet";

// 进程表读取只对暂态 exec / parse 失败做有限重试（最多 3 次，间隔 0.5s / 1s）；
// 重试、漏采与时间缺口都记进 progress 与 final report，长测验收必须能看到覆盖缺口。
const SAMPLE_RETRY_MAX_ATTEMPTS = 3;
const SAMPLE_RETRY_DELAYS_MS = [500, 1000] as const;
const SAMPLING = createSamplingStats({
	maxAttempts: SAMPLE_RETRY_MAX_ATTEMPTS,
	delaysMs: SAMPLE_RETRY_DELAYS_MS,
});

// Windows 原生采样的报告级汇总（恒定大小）：快照时间、Chromium 补充 pid、快照后退出 pid。
const WINDOWS_NATIVE_TOTALS = {
	snapshots: 0,
	firstSnapshotAt: null as string | null,
	lastSnapshotAt: null as string | null,
	maxDurationMs: 0,
	appMetricSupplementedPids: 0,
	appMetricMissingPids: 0,
	exitedDuringSamplePids: 0,
};

function recordWindowsNativeSample(meta: WindowsNativeSamplingMetadata | null): void {
	if (!meta) return;
	WINDOWS_NATIVE_TOTALS.snapshots += 1;
	WINDOWS_NATIVE_TOTALS.firstSnapshotAt ??= meta.snapshotAt;
	WINDOWS_NATIVE_TOTALS.lastSnapshotAt = meta.snapshotAt;
	WINDOWS_NATIVE_TOTALS.maxDurationMs = Math.max(WINDOWS_NATIVE_TOTALS.maxDurationMs, meta.durationMs);
	WINDOWS_NATIVE_TOTALS.appMetricSupplementedPids += meta.appMetricSupplementPids.length;
	WINDOWS_NATIVE_TOTALS.appMetricMissingPids += meta.appMetricPidsMissingFromSnapshot.length;
	WINDOWS_NATIVE_TOTALS.exitedDuringSamplePids += meta.exitedDuringSample.length;
}

type BenchSession = {
	id: string;
	title: string;
	endMarker: string;
};

type Bench = {
	project: SeedProject;
	sessions: BenchSession[];
	files: { projectPath: string; fileName: string; entries: unknown[] }[];
};

const BASE_TIMESTAMP = Date.UTC(2026, 0, 1, 8, 0, 0);

const FILLER = "合成历史段落：窗口失焦之后，渲染器仍保留已挂载的会话视图、消息节点与历史分页缓存；" + "这段文字只用于制造稳定的文本量，不包含任何真实会话内容、密钥或用户数据。";

function isoAt(offsetMs: number): string {
	return new Date(BASE_TIMESTAMP + offsetMs).toISOString();
}

function assistantBody(session: BenchSession, turn: number): string {
	const paragraphs = Array.from({ length: 24 }, (_, index) => {
		const tag = `${session.title}-${String(turn + 1).padStart(2, "0")}-${String(index + 1).padStart(2, "0")}`;
		return `第 ${turn + 1} 轮 · 第 ${index + 1} 段｜${FILLER}｜${tag}`;
	});
	return `${session.endMarker}\n\n${paragraphs.join("\n\n")}\n\n${session.endMarker}`;
}

function buildBench(sessionCount: number, turns: number): Bench {
	const project = makeSeedProject("MemBench Project");
	const sessions: BenchSession[] = Array.from({ length: sessionCount }, (_, index) => {
		const suffix = String(index + 1).padStart(2, "0");
		return {
			id: `membench-h${suffix}`,
			title: `MEMBENCH-H${suffix}`,
			endMarker: `MEMBENCH-H${suffix}-END`,
		};
	});

	const files = sessions.map((session, sessionIndex) => {
		const entries: unknown[] = [
			{
				id: "session",
				type: "session",
				version: 3,
				parentId: null,
				name: session.title,
				cwd: project.path,
				timestamp: isoAt(sessionIndex * 60_000),
			},
		];
		let parentId = "session";
		for (let turn = 0; turn < turns; turn += 1) {
			const userId = `${session.id}-u${String(turn + 1).padStart(3, "0")}`;
			const assistantId = `${session.id}-a${String(turn + 1).padStart(3, "0")}`;
			entries.push({
				id: userId,
				parentId,
				type: "message",
				timestamp: isoAt(sessionIndex * 60_000 + turn * 120_000),
				message: {
					role: "user",
					content: [
						{
							type: "text",
							text: `继续合成历史：${session.title} 第 ${turn + 1} 轮。`,
						},
					],
				},
			});
			entries.push({
				id: assistantId,
				parentId: userId,
				type: "message",
				timestamp: isoAt(sessionIndex * 60_000 + turn * 120_000 + 30_000),
				message: {
					role: "assistant",
					content: [{ type: "text", text: assistantBody(session, turn) }],
				},
			});
			parentId = assistantId;
		}
		return {
			projectPath: project.path,
			// 每个文件必须显式命名：fixture 默认名按 cwd 生成，多个 seed 会互相覆盖。
			fileName: `${session.id}.jsonl`,
			entries,
		};
	});

	return { project, sessions, files };
}

const BENCH = ENABLED && SUPPORTED ? buildBench(SESSION_COUNT, TURNS) : null;

test.use({
	seedProjects: async ({}, use) => {
		await use(BENCH ? [BENCH.project] : []);
	},
	seedSessionFiles: async ({}, use) => {
		// 函数式覆盖：>=2 个种子写成数组字面量会被 Playwright 当成 [value, options] 元组。
		await use(BENCH?.files ?? []);
	},
	seedSettings: async ({}, use) => {
		await use({ sidebarSessionPageSize: 50, sessionTabOpenMode: "permanent" });
	},
	launchArgs: async ({}, use) => {
		// 保持与生产相同的启动参数，不开放或调用强制 GC。
		await use([]);
	},
	e2eWindowMode: WINDOW_MODE,
});

/**
 * 仅本地 out/ 运行时预检 renderer。fixture 在 beforeAll 之后才启动 Electron，所以过期
 * 构建会在这里中止，不会先拉起窗口再失败。packaged executable 不读 out/renderer，显式
 * 标记为 skipped，不能混同为本地产物已验证。
 */
let RENDERER_BUILD: RendererBuildEvidence | null = null;

test.beforeAll(() => {
	if (!ENABLED || !SUPPORTED) return;
	const evidence = inspectRendererBuild({
		repoRoot: process.cwd(),
		packaged: Boolean(process.env.PIDEK_E2E_EXECUTABLE_PATH),
	});
	RENDERER_BUILD = evidence;
	if (evidence.status === "packaged-skipped") {
		console.log("[memory-benchmark] renderer 预检跳过：packaged executable，不读取 out/renderer");
		return;
	}
	console.log(`[memory-benchmark] renderer 预检 ${evidence.status}: entry=${evidence.entryScript.path} mtime=${evidence.entryScript.mtime ?? "unknown"} sha256=${evidence.entryScript.sha256 ?? "unknown"} basis=${evidence.artifactMtime ?? "unknown"}`);
	assertRendererBuildFresh(evidence);
});

type ProcRow = {
	RssBytes?: number;
	ProcessId: number;
	ParentProcessId: number;
	Name: string;
	WorkingSetSize: number;
	PrivatePageCount: number;
	CommandLine: string | null;
};

type AppMetric = {
	pid: number;
	type: string;
	name: string;
	serviceName: string;
	workingSetBytes: number;
};

type CategoryAggregate = {
	count: number;
	workingSetBytes: number;
	rssBytes: number;
	privateBytes: number;
};

/** parent=父链；commandline=Unix marker 兜底；app-metric=Windows 原生路径的 Chromium 补充。 */
type AttachReason = "parent" | "commandline" | "app-metric";

/** 一次进程表读取的完整结果：行、附加依据、Windows 原生采样元数据（Unix 为 null）。 */
type TableRead = {
	rows: ProcRow[];
	attached: ReadonlyMap<number, AttachReason>;
	windowsNative: WindowsNativeSamplingMetadata | null;
};

type ProcessRow = {
	pid: number;
	parentPid: number;
	name: string;
	category: string;
	nodeRole?: string;
	workingSetMiB: number;
	rssMiB: number;
	privateMiB: number;
	attachedBy: AttachReason;
	commandLine?: string;
};

type Sample = {
	label: string;
	capturedAt: string;
	elapsedSec: number;
	rootPid: number;
	processCount: number;
	electronProcessCount: number;
	externalProcessCount: number;
	externalNodeCount: number;
	commandLineAttachedCount: number;
	appMetricAttachedCount: number;
	/** Windows 原生快照的覆盖/时间元数据；Unix 为 null。 */
	windowsNative: WindowsNativeSamplingMetadata | null;
	workingSetBytes: number;
	rssBytes: number;
	privateBytes: number;
	electronMetricsWorkingSetBytes: number;
	electronMetricsCount: number;
	electronTreeWorkingSetBytes: number;
	byCategory: Record<string, CategoryAggregate>;
	processes: ProcessRow[];
};

type PhaseReport = {
	id: string;
	label: string;
	targetMiB: number;
	basis: "median" | "max";
	/** 主门禁：Linux=PSS，Windows=WorkingSet，macOS=RSS。 */
	gateMetric: "pss" | "workingset" | "rss";
	pass: boolean;
	/** 旧 RSS 口径用同一阈值判定的结果；Linux 上仅信息列，不替换 pass。 */
	legacyRssPass: boolean;
	summary: PhaseSummary;
	processes?: ProcessRow[];
};

function round(value: number, digits = 1): number {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}

// ps 的 rss 单位为 KiB。Linux 用 /proc smaps_rollup 的 PSS 分摊共享页，macOS 使用 RSS。
function linuxPss(ProcessId: number, fallbackRss: number) {
	try {
		const text = readFileSync(`/proc/${ProcessId}/smaps_rollup`, "utf8");
		const value = (key: string) => {
			const match = new RegExp(`^${key}:\\s+(\\d+)\\s+kB$`, "m").exec(text);
			return match ? Number(match[1]) * 1024 : 0;
		};
		return {
			pss: value("Pss") || fallbackRss,
			privateBytes: value("Private_Clean") + value("Private_Dirty"),
		};
	} catch {
		return { pss: fallbackRss, privateBytes: Number.NaN };
	}
}

type SwapSnapshot = {
	available: boolean | null;
	devices: { name: string; sizeMiB: number; usedMiB: number }[];
};

// /proc/swaps 记录真实可换出空间；报告里要能区分「无 swap」和「未检查」。
function readLinuxSwapSnapshot(): SwapSnapshot | null {
	if (process.platform !== "linux") return null;
	try {
		const lines = readFileSync("/proc/swaps", "utf8")
			.trim()
			.split("\n")
			.slice(1)
			.filter((line) => line.trim().length > 0);
		const devices = lines.map((line) => {
			const parts = line.trim().split(/\s+/);
			return {
				name: parts[0] ?? "unknown",
				sizeMiB: mib(Number(parts[2] ?? 0) * 1024),
				usedMiB: mib(Number(parts[3] ?? 0) * 1024),
			};
		});
		return { available: devices.length > 0, devices };
	} catch {
		// 读不到 /proc/swaps 时不能伪装成「无 swap」。
		return { available: null, devices: [] };
	}
}

// ps 的 rss 单位为 KiB。仅取进程名，不读取参数或环境变量。
function readUnixProcessTable(): ProcRow[] {
	const raw = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss=,comm="], {
		encoding: "utf8",
		maxBuffer: 16 * MIB,
		timeout: 15_000,
	});
	return raw
		.trim()
		.split("\n")
		.map((line) => {
			const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
			if (!row) throw new ProcessTableParseError("无法解析 ps 进程表");
			const pid = Number(row[1]);
			const rss = Number(row[3]) * 1024;
			const memory = process.platform === "linux" ? linuxPss(pid, rss) : { pss: rss, privateBytes: Number.NaN };
			return {
				ProcessId: pid,
				ParentProcessId: Number(row[2]),
				RssBytes: rss,
				WorkingSetSize: memory.pss,
				Name: row[4].split("/").pop() || "unknown",
				PrivatePageCount: memory.privateBytes,
				CommandLine: null,
			};
		});
}

/**
 * Windows：原生 Toolhelp 全表 pid/ppid/name，再只对父树 + app.getAppMetrics 补充 pid 读内存。
 * 原生快照没有命令行，所以这里不再有 marker 兜底；覆盖限制写在 metadata.orphanCoverage，
 * 不能默认为「没有孤儿」。无关 pid 不读内存，也不构造 0 字节行。
 */
function readWindowsProcessTable(rootPid: number, appMetricPids: readonly number[]): TableRead {
	const native = collectWindowsProcessTree({ rootPid, extraPids: appMetricPids });
	const rows: ProcRow[] = [];
	for (const row of native.rows) {
		const memory = native.memory.get(row.pid);
		// 未读内存的无关 pid 与「快照后已退出」的 pid 一律不构造行，避免出现 0 字节样本。
		if (!memory) continue;
		rows.push({
			ProcessId: row.pid,
			ParentProcessId: row.parentPid,
			Name: row.name,
			WorkingSetSize: memory.workingSetBytes,
			PrivatePageCount: memory.privateBytes,
			CommandLine: null,
		});
	}
	return { rows, attached: native.attached, windowsNative: native.metadata };
}

function categoryOf(row: ProcRow, metric: AppMetric | undefined): string {
	if (metric) {
		const type = metric.type.toLowerCase();
		const identity = `${metric.name} ${metric.serviceName}`.toLowerCase();
		if (identity.includes("dsh")) return "dsh-host";
		if (type === "browser") return "main";
		if (type === "tab" || type === "renderer") return "renderer";
		if (type.includes("gpu")) return "gpu";
		if (type === "utility") return "utility";
		return `electron-${type || "other"}`;
	}
	const name = row.Name.toLowerCase().replace(/\.exe$/, "");
	if (name === "node") return "external-node";
	// Linux Node 24 的 comm 可能是 MainThread。只解析已纳入进程树的可执行文件名。
	if (process.platform === "linux" && name === "mainthread") {
		try {
			if (/\/node(js)?$/.test(readlinkSync(`/proc/${row.ProcessId}/exe`))) return "external-node";
		} catch {
			// 进程已结束或 /proc 受限，仍计入原始 RSS。
		}
	}
	if (name === "cmd") return "external-cmd";
	return `external-${name || "unknown"}`;
}

async function readAppMetrics(app: ElectronApplication): Promise<AppMetric[]> {
	return app.evaluate(({ app: electronApp }) =>
		electronApp.getAppMetrics().map((metric) => ({
			pid: metric.pid,
			type: metric.type,
			name: metric.name ?? "",
			serviceName: "serviceName" in metric ? (metric.serviceName ?? "") : "",
			workingSetBytes: (metric.memory?.workingSetSize ?? 0) * 1024,
		})),
	);
}

/**
 * 读进程表：只有暂态 exec / parse / 原生快照失败才按 0.5s / 1s 有限重试，每次重试都重新读取。
 * 重试耗尽即记录漏采并抛出——不跳过、不按 0 计、不沿用上一次采样冒充新采样。
 * 重试成功也记一条 recovered 时间缺口，让报告能说明这段时间没有新样本。
 */
async function readProcessTableWithRetry(label: string, readTable: () => TableRead): Promise<TableRead> {
	try {
		const outcome: SampleReadOutcome<TableRead> = await readWithRetry(readTable, {
			label,
			maxAttempts: SAMPLE_RETRY_MAX_ATTEMPTS,
			delaysMs: SAMPLE_RETRY_DELAYS_MS,
			// Linux/macOS 仍按原 exec/parse 暂态判定；Windows 原生错误额外按 ROOT/TREE 失败重试。
			isTransient: (error) => isTransientProcessSampleError(error) || isWindowsProcessTableRetryable(error),
			onRetry: (event) => console.warn(`[memory-benchmark] ${label} 进程表读取失败（第 ${event.attempt}/${event.maxAttempts} 次尝试），${event.delayMs}ms 后重试：${event.error}`),
		});
		const gap = recordSampleRead(SAMPLING, label, outcome);
		if (gap) console.warn(`[memory-benchmark] 采样重试成功 label=${label} attempts=${gap.attempts} gapMs=${gap.durationMs}`);
		return outcome.value;
	} catch (error) {
		const gap = recordSampleMiss(SAMPLING, label, error);
		console.warn(`[memory-benchmark] 漏采 label=${label} attempts=${gap.attempts} gapMs=${gap.durationMs}: ${gap.reason}`);
		throw error;
	}
}

async function captureSample(app: ElectronApplication, rootPid: number, label: string, startedAt: number, userDataPath: string, includeProcesses: boolean): Promise<Sample> {
	const metrics = await readAppMetrics(app);
	const metricByPid = new Map(metrics.map((metric) => [metric.pid, metric]));
	// Windows：原生 Toolhelp 全表 + 只对父树/Chromium 补充 pid 读内存（不再跑 CIM）。
	// Unix：ps 全表 + 现有 marker 兜底，口径与阈值完全不变。
	const tableRead = await readProcessTableWithRetry(label, () => {
		if (IS_WINDOWS)
			return readWindowsProcessTable(
				rootPid,
				metrics.map((metric) => metric.pid),
			);
		const rows = readUnixProcessTable();
		const attached = collectTreePids(rows, rootPid, [BENCH?.project.path ?? "", userDataPath].filter(Boolean), {
			// 父进程被重新挂载/退出时父链会断，用隔离路径兜底；但不得把 root 祖先 cmd 或
			// 测试 runner 的父 shell 子树当成 Electron 树，否则会附加无关实例。
			excludePids: collectFallbackExcludedPids(rows, rootPid, process.pid),
		});
		return { rows, attached, windowsNative: null };
	});
	recordWindowsNativeSample(tableRead.windowsNative);
	const { attached } = tableRead;
	const rows = tableRead.rows.filter((row) => attached.has(row.ProcessId));

	const byCategory: Record<string, CategoryAggregate> = {};
	let workingSetBytes = 0;
	let rssBytes = 0;
	let privateBytes = 0;
	let electronProcessCount = 0;
	let externalProcessCount = 0;
	let externalNodeCount = 0;
	let electronTreeWorkingSetBytes = 0;
	let commandLineAttachedCount = 0;
	let appMetricAttachedCount = 0;

	const processes: ProcessRow[] = rows.map((row) => {
		const metric = metricByPid.get(row.ProcessId);
		const category = categoryOf(row, metric);
		workingSetBytes += row.WorkingSetSize;
		rssBytes += row.RssBytes ?? row.WorkingSetSize;
		privateBytes += row.PrivatePageCount;
		const aggregate = (byCategory[category] ??= {
			count: 0,
			workingSetBytes: 0,
			rssBytes: 0,
			privateBytes: 0,
		});
		aggregate.count += 1;
		aggregate.workingSetBytes += row.WorkingSetSize;
		aggregate.rssBytes += row.RssBytes ?? row.WorkingSetSize;
		aggregate.privateBytes += row.PrivatePageCount;
		if (metric) {
			electronProcessCount += 1;
			electronTreeWorkingSetBytes += row.WorkingSetSize;
		} else {
			externalProcessCount += 1;
			if (category === "external-node") externalNodeCount += 1;
		}
		const attachedBy = attached.get(row.ProcessId) ?? "parent";
		if (attachedBy === "commandline") commandLineAttachedCount += 1;
		else if (attachedBy === "app-metric") appMetricAttachedCount += 1;
		return {
			pid: row.ProcessId,
			parentPid: row.ParentProcessId,
			name: row.Name,
			category,
			nodeRole: category === "external-node" ? (["--version", "--list-models", "--models", "--mode rpc", "npm-cli", "mock-pi", "--rpc"].find((flag) => row.CommandLine?.includes(flag)) ?? "other") : undefined,
			workingSetMiB: mib(row.WorkingSetSize),
			rssMiB: mib(row.RssBytes ?? row.WorkingSetSize),
			privateMiB: mib(row.PrivatePageCount),
			attachedBy,
			commandLine: undefined,
		};
	});
	processes.sort((a, b) => b.workingSetMiB - a.workingSetMiB);

	const electronMetricsWorkingSetBytes = metrics.reduce((sum, metric) => sum + metric.workingSetBytes, 0);
	return {
		label,
		capturedAt: new Date().toISOString(),
		elapsedSec: round((Date.now() - startedAt) / 1000, 1),
		rootPid,
		processCount: rows.length,
		electronProcessCount,
		externalProcessCount,
		externalNodeCount,
		commandLineAttachedCount,
		appMetricAttachedCount,
		workingSetBytes,
		rssBytes,
		privateBytes,
		electronMetricsWorkingSetBytes,
		electronMetricsCount: metrics.length,
		electronTreeWorkingSetBytes,
		windowsNative: tableRead.windowsNative,
		byCategory,
		processes: includeProcesses ? processes : [],
	};
}

function peakOf(samples: Sample[]): Sample | undefined {
	return samples.reduce<Sample | undefined>((peak, sample) => (!peak || sample.workingSetBytes > peak.workingSetBytes ? sample : peak), undefined);
}

function toSeries(sample: Sample): SampleSeriesRow {
	return {
		workingSetBytes: sample.workingSetBytes,
		rssBytes: sample.rssBytes,
		privateBytes: sample.privateBytes,
		processCount: sample.processCount,
		externalProcessCount: sample.externalProcessCount,
		externalNodeCount: sample.externalNodeCount,
	};
}

function addPhase(phases: PhaseReport[], id: string, label: string, targetMiB: number, series: SampleSeriesRow[], peakProcesses?: ProcessRow[]): void {
	const gate = evaluatePhaseGate(series, targetMiB, process.platform);
	const summary = summarizeSeries(series);
	console.log(
		id,
		gate.primary.peakMiB,
		(peakProcesses ?? []).filter((p) => p.nodeRole).map((p) => p.nodeRole),
	);
	phases.push({
		id,
		label,
		targetMiB,
		basis: "max",
		gateMetric: gate.primary.metric,
		pass: gate.primary.pass,
		legacyRssPass: gate.legacyRss.pass,
		summary,
		processes: peakProcesses,
	});
}

function compactSample(sample: Sample) {
	return {
		label: sample.label,
		elapsedSec: sample.elapsedSec,
		workingSetMiB: mib(sample.workingSetBytes),
		rssMiB: mib(sample.rssBytes),
		privateMiB: mib(sample.privateBytes),
		processCount: sample.processCount,
		electronProcessCount: sample.electronProcessCount,
		externalProcessCount: sample.externalProcessCount,
		externalNodeCount: sample.externalNodeCount,
		commandLineAttachedCount: sample.commandLineAttachedCount,
		appMetricAttachedCount: sample.appMetricAttachedCount,
		nativeSnapshotAt: sample.windowsNative?.snapshotAt ?? null,
		nativeSnapshotDurationMs: sample.windowsNative?.durationMs ?? null,
		nativeAppMetricMissingPids: sample.windowsNative?.appMetricPidsMissingFromSnapshot.length ?? null,
		nativeOrphanCoverage: sample.windowsNative?.orphanCoverage ?? null,
		electronMetricsWorkingSetMiB: mib(sample.electronMetricsWorkingSetBytes),
		byCategory: Object.fromEntries(
			Object.entries(sample.byCategory).map(([category, aggregate]) => [
				category,
				{
					count: aggregate.count,
					workingSetMiB: mib(aggregate.workingSetBytes),
					privateMiB: mib(aggregate.privateBytes),
				},
			]),
		),
	};
}

async function takeSample(app: ElectronApplication, rootPid: number, label: string, startedAt: number, userDataPath: string, includeProcesses = false): Promise<Sample> {
	return captureSample(app, rootPid, label, startedAt, userDataPath, includeProcesses);
}

async function sampleBurst(app: ElectronApplication, rootPid: number, prefix: string, count: number, startedAt: number, userDataPath: string): Promise<Sample[]> {
	const samples: Sample[] = [];
	for (let index = 0; index < count; index += 1) {
		if (index > 0) await new Promise((resolve) => setTimeout(resolve, 800));
		samples.push(await takeSample(app, rootPid, `${prefix}-${index + 1}`, startedAt, userDataPath, true));
	}
	return samples;
}

async function selectSeedProject(window: Page, bench: Bench): Promise<void> {
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.getByRole("button", { name: /MemBench Project/ }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	// 项目主行同时选择项目并切换手风琴；新会话入口会 revealProject，把折叠状态收回展开。
	await projectRow.press("Enter");
	await window.waitForTimeout(400);
}

async function startLiveAgent(window: Page): Promise<void> {
	const newSession = window.getByRole("button", { name: "新建会话", exact: true }).first();
	await expect(newSession).toBeVisible({ timeout: 20_000 });
	await newSession.click();
	const composer = window.locator(".composer .rich-input").first();
	await expect(composer).toHaveAttribute("contenteditable", "true", {
		timeout: 20_000,
	});
	await composer.click();
	await window.keyboard.type("MEMBENCH 基线");
	await window.keyboard.press("Enter");
	await expect(window.locator(".message-timeline").filter({ hasText: "流式渲染验证完成" }).first()).toContainText("流式渲染验证完成", { timeout: 60_000 });
}

async function revealHistory(window: Page, bench: Bench): Promise<void> {
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.getByRole("button", { name: /MemBench Project/ }).first();
	await projectRow.press("Enter");
	await window.waitForTimeout(300);
	// 项目行同时负责手风琴折叠：先看种子会话行是否已渲染，没有才点项目行展开。
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const firstRow = window.getByRole("button", { name: new RegExp(bench.sessions[0].title) }).first();
		if ((await firstRow.count()) > 0) break;
		if ((await projectRow.count()) > 0) await projectRow.press("Enter");
		await window.waitForTimeout(800);
	}
	for (const session of bench.sessions) {
		await expect(window.getByRole("button", { name: new RegExp(session.title) })).toHaveCount(1, { timeout: 20_000 });
	}
}

async function openHistory(window: Page, session: BenchSession): Promise<void> {
	const row = window.getByRole("button", { name: new RegExp(session.title) }).first();
	await row.click();
	await expect(window.locator(".message-timeline").filter({ hasText: session.endMarker }).first()).toContainText(session.endMarker, { timeout: 30_000 });
	await window.waitForTimeout(120);
}

async function closeAllSessionTabs(window: Page): Promise<number> {
	let closed = 0;
	for (let guard = 0; guard < 80; guard += 1) {
		const clicked = await window.evaluate(() => {
			const button = document.querySelector('.session-tabs-bar [role="tab-close"]');
			if (!(button instanceof HTMLElement)) return false;
			button.click();
			return true;
		});
		if (!clicked) break;
		closed += 1;
		await window.waitForTimeout(150);
	}
	await expect(window.locator('.session-tabs-bar [role="tab"]')).toHaveCount(0, { timeout: 15_000 });
	return closed;
}

function printReport(report: Record<string, any>, reportPath: string): void {
	const lines: string[] = [];
	const phases = report.phases as PhaseReport[];
	lines.push("");
	lines.push(`PiDeck full-process-tree memory benchmark · ${report.meta.label}`);
	lines.push(`  electron ${report.meta.versions.electron} / node ${report.meta.versions.node} · ${report.meta.cpu} · ${report.meta.totalMemMiB} MiB RAM`);
	const gateBasis = report.meta.gate.primaryBasis as string;
	const legacySameAsGate = gateBasis === "rss";
	const renderer = report.meta.rendererBundle as RendererBuildEvidence | undefined;
	lines.push(`  window=${report.meta.windowMode} · softwareRendering=${report.meta.softwareRendering} · sessions=${report.config.sessions} × ${report.config.turns} turns · loops=${report.config.loops} · out/main=${report.meta.outMtime ?? "unknown"}`);
	if (report.meta.swap) {
		const swap = report.meta.swap;
		const state = swap.available === null ? "unknown (read failed)" : swap.available ? `${swap.devices.length} device(s)` : "none (no-swap profile)";
		lines.push(`  linux swap: ${state}`);
	}
	lines.push(`  targets: idle < ${IDLE_TARGET_MIB} MiB (max), active < ${ACTIVE_TARGET_MIB} MiB (max)`);
	lines.push(`  gate: ${gateBasis} (Linux=PSS, Windows=WorkingSet, macOS=RSS); legacy RSS column uses the same target${legacySameAsGate ? " (same metric as gate on this platform)" : " — informational, does not replace the PSS gate"}`);
	const sampling = report.meta.sampling as SamplingMetadata | undefined;
	if (sampling) {
		const gapState = sampling.complete ? (sampling.timeGaps.count === 0 ? "none" : `${sampling.timeGaps.count} gap(s), ${sampling.timeGaps.totalMs}ms total, max ${sampling.timeGaps.maxMs}ms`) : `INCOMPLETE — ${sampling.samplesMissed} missed sample(s)`;
		lines.push(`  sampling: ${sampling.samplesCaptured}/${sampling.samplesRequested} captured · retries=${sampling.retries} on ${sampling.retriedSamples} sample(s) · time gaps=${gapState}`);
		if (!sampling.continuous) lines.push(`    ${sampling.note}`);
	}
	const windowsNative = report.meta.windowsNative as Record<string, any> | undefined;
	if (windowsNative) {
		lines.push(
			`  windows native: ${windowsNative.mode} · snapshots=${windowsNative.snapshots} · last=${windowsNative.lastSnapshotAt ?? "unknown"} · max snapshot+read=${windowsNative.maxDurationMs}ms · app-metric supplements=${windowsNative.appMetricSupplementedPids} · app-metric missing=${windowsNative.appMetricMissingPids} · exited-after-snapshot=${windowsNative.exitedDuringSamplePids}`,
		);
		lines.push(`  windows orphan coverage: ${windowsNative.orphanCoverage} — ${windowsNative.orphanCoverageNote}`);
	}
	if (renderer) {
		const entry = renderer.entryScript;
		lines.push(`  renderer=${renderer.status} · entry=${entry.path} · mtime=${entry.mtime ?? "unknown"} · sha256=${entry.sha256 ? `${entry.sha256.slice(0, 12)}…` : "unknown"}`);
		lines.push(`    basis=${renderer.artifactBasis} ${renderer.artifactMtime ?? "unknown"} · sources=${renderer.sources.length} stale=${renderer.staleSources.length} missing=${renderer.missingSources.length}`);
		lines.push(`    limitation: ${renderer.limitations[0]}`);
	}
	lines.push("");
	lines.push("phase                     n   min    median   max    ext  target  gate      legacy-rss");
	for (const phase of phases) {
		const summary = phase.summary;
		lines.push(
			`${phase.id.padEnd(24)} ${String(summary.samples).padStart(2)}  ${String(summary.workingSetMiB.min).padStart(5)}  ${String(summary.workingSetMiB.median).padStart(6)}  ${String(summary.workingSetMiB.max).padStart(5)}  ${String(summary.maxExternalCount).padStart(3)}  ${String(phase.targetMiB).padStart(4)}  ${`${phase.gateMetric}:${phase.pass ? "PASS" : "OVER"}`.padEnd(9)} ${legacySameAsGate ? "(same)" : `rss:${phase.legacyRssPass ? "PASS" : "OVER"}`}`,
		);
	}
	lines.push("");
	const switchPeaks = report.points
		.filter((point: any) => point.phaseId.startsWith("switch-loop-"))
		.reduce((peaks: Record<string, number>, point: any) => {
			peaks[point.phaseId] = Math.max(peaks[point.phaseId] ?? 0, point.sample.workingSetMiB);
			return peaks;
		}, {});
	lines.push(
		report.config.perSwitchPoints
			? `switch peaks: ${Object.entries(switchPeaks)
					.map(([key, value]) => `${key}=${value}MiB`)
					.join(" · ")}`
			: `switch peaks: per-switch points omitted (soak ${report.config.soakMinutes} min >= 120; see switch-all phase)`,
	);
	const notable = ["idle-startup", "idle-with-agent", "switch-loop-1", "reclaim"];
	for (const phaseId of notable) {
		const phase = phases.find((item) => item.id === phaseId);
		if (!phase?.processes) continue;
		const external = phase.processes.filter((row) => row.category.startsWith("external"));
		lines.push("");
		lines.push(`[${phaseId}] top processes (${phase.processes.length} total, ${external.length} non-Electron):`);
		for (const row of phase.processes.slice(0, 8)) {
			lines.push(`  ${row.workingSetMiB.toFixed(1).padStart(7)} MiB  ${row.category.padEnd(16)} ${row.name} pid=${row.pid} ppid=${row.parentPid}${row.commandLine ? `  ${row.commandLine}` : ""}`);
		}
	}
	lines.push("");
	lines.push(`checks: ${JSON.stringify(report.checks)}`);
	if (report.pageErrors.length > 0) lines.push(`pageErrors: ${report.pageErrors.join(" | ")}`);
	lines.push(`JSON: ${relative(process.cwd(), reportPath)}`);
	lines.push("");
	console.log(lines.join("\n"));
}

test(`${process.platform} full process tree memory benchmark`, async ({ app, window }) => {
	app.process().stdout?.on("data", (chunk) => {
		for (const line of String(chunk).split("\n")) if (line.startsWith("[memory")) console.log(line);
	});
	app.process().stderr?.on("data", (chunk) => {
		for (const line of String(chunk).split("\n")) if (line.startsWith("[memory")) console.log(line);
	});
	const bench = BENCH;
	if (!bench) throw new Error("benchmark seeds 未初始化");
	const startedAt = Date.now();
	const phases: PhaseReport[] = [];
	const points: {
		phaseId: string;
		loop: number;
		session: string;
		sample: ReturnType<typeof compactSample>;
	}[] = [];
	const pageErrors: string[] = [];
	window.on("pageerror", (error) => pageErrors.push(error.message));

	const rootPid = await app.evaluate(() => process.pid);
	if (!rootPid) throw new Error("Electron main pid 不可用");
	const mainPid = await app.evaluate(() => process.pid);
	const userDataPath = await app.evaluate(({ app: electronApp }) => electronApp.getPath("userData"));
	const versions = await app.evaluate(() => ({
		electron: process.versions.electron,
		chrome: process.versions.chrome,
		node: process.versions.node,
	}));
	const appVersion = await app.evaluate(({ app: electronApp }) => electronApp.getVersion());
	let outMtime: string | null = null;
	try {
		outMtime = statSync(join(process.cwd(), "out", "main", "index.js")).mtime.toISOString();
	} catch {
		outMtime = null;
	}

	// 长测进度检查点：只维护峰值/计数（O(1) 增量），不把采样序列写盘或每轮排序。
	// 72 小时 soak 在中途或超时被杀时，这里保留最近一分钟内的状态，且 verdict 一定是
	// incomplete，不能当作最终通过。
	const progressPeaks = createProgressPeaks();
	let completedSwitches = 0;
	let completedLoops = 0;
	let lastCheckpointAt = 0;
	let reportPathForCheckpoint: string | undefined;
	const startedAtIso = new Date(startedAt).toISOString();
	const progressPath = join(process.cwd(), ".tmp", "memory-benchmark", `${LABEL}-progress.json`);
	const writeProgress = (status: "running" | "failed" | "completed", extra: { finalReportPath?: string; error?: string } = {}) => {
		const progressTmpPath = `${progressPath}.tmp`;
		try {
			const checkpoint = buildProgressCheckpoint(
				{
					label: LABEL,
					status,
					startedAt: startedAtIso,
					now: Date.now(),
					platform: process.platform,
					versions,
					outMtime,
					...(RENDERER_BUILD ? { rendererBundle: RENDERER_BUILD } : {}),
					configuredMinutes: SOAK_MINUTES,
					completedSwitches,
					completedLoops,
					gateBasis: gateBasisFor(process.platform),
					idleTargetMiB: IDLE_TARGET_MIB,
					activeTargetMiB: ACTIVE_TARGET_MIB,
					pageErrors,
					// 与最终报告同源的采样缺口账本：重试 / 漏采 / 时间缺口。
					sampling: samplingMetadata(SAMPLING),
					...extra,
				},
				progressPeaks,
			);
			mkdirSync(dirname(progressPath), { recursive: true });
			// 临时文件 + rename：被超时/崩溃打断时不会留下半截 JSON，上一份检查点仍可用。
			writeFileSync(progressTmpPath, `${JSON.stringify(checkpoint, null, 2)}\n`);
			renameSync(progressTmpPath, progressPath);
		} catch (error) {
			// 检查点只是辅助产物，写入失败不能把长测本身打挂。
			console.warn(`[memory-benchmark] 写入进度检查点失败：${error instanceof Error ? error.message : String(error)}`);
		}
		lastCheckpointAt = Date.now();
	};
	const recordSample = (sample: Sample) => recordProgressPeak(progressPeaks, toSeries(sample));
	const maybeCheckpoint = () => {
		if (Date.now() - lastCheckpointAt < 60_000) return;
		writeProgress("running");
	};
	writeProgress("running");
	console.log(`[memory-benchmark] label=${LABEL} root=${rootPid} main=${mainPid} sessions=${bench.sessions.length} turns=${TURNS} loops=${LOOPS} progress=${relative(process.cwd(), progressPath)}`);

	try {
		await expect(window.locator("#boot-overlay")).toHaveCount(0, {
			timeout: 20_000,
		});
		// 静置：等启动扫描、首屏渲染与空闲调度收敛。
		await window.waitForTimeout(5_000);

		const graphics = await app.evaluate(({ app }) => ({ accelerated: app.isHardwareAccelerationEnabled(), features: app.getGPUFeatureStatus() }));
		console.log("[memory-benchmark] graphics", JSON.stringify(graphics));
		if (process.env.PIDECK_SOFTWARE_RENDERING === "1" && (IS_WINDOWS || process.platform === "linux")) {
			expect(graphics.accelerated).toBe(false);
			expect(graphics.features.gpu_compositing).toMatch(/^(disabled|unavailable)/);
		}
		const startupSamples = await sampleBurst(app, rootPid, "idle-startup", 3, startedAt, userDataPath);
		startupSamples.forEach(recordSample);
		addPhase(phases, "idle-startup", "冷启动（未到回收期）", ACTIVE_TARGET_MIB, startupSamples.map(toSeries), peakOf(startupSamples)?.processes);
		maybeCheckpoint();

		// 侧栏默认停在「聊天」段；切到「项目」段并选中种子项目，后续新会话与历史切换都在这里。
		await selectSeedProject(window, bench);
		await startLiveAgent(window);
		await window.waitForTimeout(2_000);
		const agentSamples = await sampleBurst(app, rootPid, "idle-with-agent", 3, startedAt, userDataPath);
		agentSamples.forEach(recordSample);
		addPhase(phases, "idle-with-agent", "任务结束（尚未回收）", ACTIVE_TARGET_MIB, agentSamples.map(toSeries), peakOf(agentSamples)?.processes);
		maybeCheckpoint();

		await revealHistory(window, bench);

		// 只保留每个采样点的数值列：72 小时 soak 会有几十万次切换，保留完整 Sample
		// （含进程明细）会把测试进程自身撑成被测对象。整树最高点另存一份用于明细报告。
		const switchSeries: SampleSeriesRow[] = [];
		const extended = SOAK_MINUTES >= 120;
		let switchPeak: Sample | undefined;
		const diagnostics = [];
		const cdp = process.env.PIDECK_MEMORY_DIAGNOSTICS === "1" ? await window.context().newCDPSession(window) : undefined;
		const switchStart = Date.now();
		for (let loop = 0; loop < LOOPS || Date.now() - switchStart < SOAK_MINUTES * 60_000; loop += 1) {
			const loopSeries: SampleSeriesRow[] = [];
			let loopPeak: Sample | undefined;
			for (const session of bench.sessions) {
				await openHistory(window, session);
				const sample = await takeSample(app, rootPid, `switch-${loop + 1}-${session.title}`, startedAt, userDataPath, true);
				const series = toSeries(sample);
				loopSeries.push(series);
				switchSeries.push(series);
				if (!switchPeak || switchPeak.workingSetBytes <= sample.workingSetBytes) switchPeak = sample;
				if (!loopPeak || loopPeak.workingSetBytes <= sample.workingSetBytes) loopPeak = sample;
				// 复用已算好的 series，避免每个切点再转一份。
				recordProgressPeak(progressPeaks, series);
				completedSwitches += 1;
				maybeCheckpoint();
				if (!extended)
					points.push({
						phaseId: `switch-loop-${loop + 1}`,
						loop: loop + 1,
						session: session.title,
						sample: compactSample(sample),
					});
			}
			if (cdp) {
				const heap = await cdp.send("Runtime.getHeapUsage");
				const counts = await cdp.send("Memory.getDOMCounters");
				const attached = await window.evaluate(() => document.getElementsByTagName("*").length);
				const row = {
					loop: loop + 1,
					usedMiB: mib(heap.usedSize),
					heapMiB: mib(heap.totalSize),
					attached,
					...counts,
				};
				diagnostics.push(row);
				console.log("renderer-diagnostics", JSON.stringify(row));
			}
			addPhase(phases, `switch-loop-${loop + 1}`, `切换循环 ${loop + 1}`, ACTIVE_TARGET_MIB, loopSeries, loopPeak?.processes);
			completedLoops += 1;
			// 每轮至少落一次盘（长时间 soak 的轮次可能远超一分钟，轮内由 maybeCheckpoint 兜底）。
			writeProgress("running");
		}
		await cdp?.detach();
		addPhase(phases, "switch-all", "全部切换点", ACTIVE_TARGET_MIB, switchSeries, switchPeak?.processes);

		const closedTabs = await closeAllSessionTabs(window);
		// 不触发手动 GC：覆盖生产中自动空闲回收及多次恢复。
		for (let interval = 1; interval <= 4; interval++) {
			await window.waitForTimeout(50_000);
			const automatic = await takeSample(app, rootPid, "automatic-reclaim", startedAt, userDataPath, false);
			console.log("automatic reclaim", interval, mib(automatic.workingSetBytes));
			recordSample(automatic);
			maybeCheckpoint();
		}
		const reclaimSamples = await sampleBurst(app, rootPid, "reclaim", 3, startedAt, userDataPath);
		reclaimSamples.forEach(recordSample);
		addPhase(phases, "reclaim", "关闭 Tab + 自动空闲回收", IDLE_TARGET_MIB, reclaimSamples.map(toSeries), peakOf(reclaimSamples)?.processes);

		const agentSeries = agentSamples.map(toSeries);
		const allSeries = [...startupSamples.map(toSeries), ...agentSeries, ...switchSeries, ...reclaimSamples.map(toSeries)];
		const switchPhases = phases.filter((phase) => phase.id.startsWith("switch-loop-"));
		const checks = {
			seededSessions: bench.sessions.length,
			closedTabs,
			externalProcessObserved: allSeries.some((sample) => sample.externalProcessCount > 0),
			externalNodeObserved: agentSeries.some((sample) => sample.externalNodeCount > 0),
			coldStartupUnderActiveBudget: phases.find((phase) => phase.id === "idle-startup")?.pass ?? false,
			recentTaskUnderActiveBudget: phases.find((phase) => phase.id === "idle-with-agent")?.pass ?? false,
			activeUnderTarget: switchPhases.every((phase) => phase.pass),
			reclaimUnderTarget: phases.find((phase) => phase.id === "reclaim")?.pass ?? false,
			// 信息列：旧 RSS 口径（Linux 上共享页重复计数）。不参与 expect，不替换 PSS 主门禁。
			legacyRssActiveUnderTarget: switchPhases.every((phase) => phase.legacyRssPass),
			legacyRssReclaimUnderTarget: phases.find((phase) => phase.id === "reclaim")?.legacyRssPass ?? false,
			// 采样完整性信息列：漏采会让运行失败（不会走到这里），时间缺口仍要写明。
			samplesCaptured: SAMPLING.samplesCaptured,
			samplingMissedSamples: SAMPLING.samplesMissed,
			samplingTimeGaps: SAMPLING.gaps.length + SAMPLING.gapsOmitted,
			windowsNativeSnapshots: WINDOWS_NATIVE_TOTALS.snapshots,
			windowsNativeSupplementedPids: WINDOWS_NATIVE_TOTALS.appMetricSupplementedPids,
			windowsNativeAppMetricMissingPids: WINDOWS_NATIVE_TOTALS.appMetricMissingPids,
			windowsNativeExitedPids: WINDOWS_NATIVE_TOTALS.exitedDuringSamplePids,
			windowsNativeOrphanCoverage: IS_WINDOWS ? "not-covered: parent tree only; marker fallback removed with CIM path" : null,
		};

		const stamp = new Date().toISOString().replace(/[:.]/g, "-");
		const reportPath = join(process.cwd(), ".tmp", "memory-benchmark", `${LABEL}-${stamp}.json`);
		reportPathForCheckpoint = reportPath;
		const report = {
			meta: {
				kind: "pideck-window-full-process-tree-memory-benchmark",
				version: 2,
				label: LABEL,
				createdAt: new Date().toISOString(),
				platform: process.platform,
				osRelease: osRelease(),
				cpu: cpus()[0]?.model ?? "unknown",
				totalMemMiB: mib(totalmem()),
				windowMode: WINDOW_MODE,
				rootPid,
				mainPid,
				mainPidMatchesRoot: mainPid === rootPid,
				appVersion,
				versions,
				outMtime,
				...(RENDERER_BUILD ? { rendererBundle: RENDERER_BUILD } : {}),
				softwareRendering: process.env.PIDECK_SOFTWARE_RENDERING === "1",
				graphics,
				swap: readLinuxSwapSnapshot(),
				// 采样器自证：进程表读取重试次数、漏采数、实际时间缺口。
				sampling: samplingMetadata(SAMPLING),
				...(IS_WINDOWS
					? {
							windowsNative: {
								mode: "koffi:kernel32!CreateToolhelp32Snapshot+Process32FirstW/NextW + psapi!GetProcessMemoryInfo(PROCESS_MEMORY_COUNTERS_EX)",
								commandLineCoverage: "unavailable",
								orphanCoverage: "not-covered: parent tree only; marker fallback removed with CIM path",
								orphanCoverageNote: WINDOWS_ORPHAN_COVERAGE_NOTE,
								workingSetGate: "unchanged: WorkingSetSize with 400/1024 MiB targets",
								appMetricSupplement: "app.getAppMetrics pids missing from the parent tree are read and marked app-metric",
								snapshots: WINDOWS_NATIVE_TOTALS.snapshots,
								firstSnapshotAt: WINDOWS_NATIVE_TOTALS.firstSnapshotAt,
								lastSnapshotAt: WINDOWS_NATIVE_TOTALS.lastSnapshotAt,
								maxDurationMs: WINDOWS_NATIVE_TOTALS.maxDurationMs,
								appMetricSupplementedPids: WINDOWS_NATIVE_TOTALS.appMetricSupplementedPids,
								appMetricMissingPids: WINDOWS_NATIVE_TOTALS.appMetricMissingPids,
								exitedDuringSamplePids: WINDOWS_NATIVE_TOTALS.exitedDuringSamplePids,
							},
						}
					: {}),
				gate: {
					primaryBasis: gateBasisFor(process.platform),
					legacyRss: "Same idle/active targets evaluated on summed raw RSS. On Linux this is informational only: the primary gate stays PSS and the two results must not be substituted for each other.",
				},
				measurement: !IS_WINDOWS
					? process.platform === "linux"
						? "Linux: sum of /proc/<pid>/smaps_rollup PSS (shared pages proportionally attributed) for the main process tree; raw RSS and private bytes reported separately; detached orphans excluded."
						: "Unix: sum of ps RSS for the main process tree; shared pages may repeat; detached orphans excluded."
					: "Sum of WorkingSetSize over the native Toolhelp parent tree of the Electron main pid (kernel32!CreateToolhelp32Snapshot + psapi!GetProcessMemoryInfo; no PowerShell/CIM). Toolhelp snapshots carry no command line, so command-line marker orphan fallback is unavailable: detached orphans are excluded and reported via meta.windowsNative.orphanCoverage=not-covered. app.getAppMetrics pids missing from the parent tree are read and marked app-metric. Shared pages may be double-counted; PrivateUsage is reported separately.",
			},
			targets: {
				idleMiB: IDLE_TARGET_MIB,
				activeMiB: ACTIVE_TARGET_MIB,
				legacyRssUsesSameTargets: true,
			},
			config: {
				sessions: bench.sessions.length,
				turns: TURNS,
				loops: switchSeries.length / bench.sessions.length,
				soakMinutes: SOAK_MINUTES,
				label: LABEL,
				perSwitchPoints: !extended,
			},
			checks,
			phases,
			points,
			diagnostics,
			pageErrors,
		};
		mkdirSync(dirname(reportPath), { recursive: true });
		writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
		printReport(report, reportPath);

		// 同时验证进程树覆盖与目标阈值；数值超标时必须失败，报告仍保留。
		expect(pageErrors).toEqual([]);
		expect(checks.seededSessions).toBe(bench.sessions.length);
		expect(checks.externalProcessObserved).toBe(true);
		expect(checks.externalNodeObserved, "必须计入实际 Agent 子进程").toBe(true);
		expect(checks.closedTabs).toBeGreaterThan(0);
		expect(checks.coldStartupUnderActiveBudget, "冷启动总进程树工作集 <1GiB").toBe(true);
		expect(checks.reclaimUnderTarget, "自动回收后的总进程树工作集 <400MiB").toBe(true);
		expect(checks.activeUnderTarget, "多会话切换总进程树工作集 <1GiB").toBe(true);
		expect(checks.recentTaskUnderActiveBudget, "任务刚结束总进程树工作集 <1GiB").toBe(true);
		// 只有全部断言通过后才标记最终完成；任何中途失败/超时都保留 running/failed 检查点。
		writeProgress("completed", { finalReportPath: reportPath });
	} catch (error) {
		// writeProgress 内部已吞掉 IO 错误，不会掩盖这里的原始失败；已写入的检查点保留。
		writeProgress("failed", {
			error: error instanceof Error ? error.message : String(error),
			...(reportPathForCheckpoint ? { finalReportPath: reportPathForCheckpoint } : {}),
		});
		throw error;
	}
});

test(`${process.platform} idle agent returns below 400 MiB without manual GC`, async ({ app, window }) => {
	const bench = BENCH;
	if (!bench) throw new Error("benchmark seeds 未初始化");
	await expect(window.locator("#boot-overlay")).toHaveCount(0, {
		timeout: 20_000,
	});
	await selectSeedProject(window, bench);
	await startLiveAgent(window);
	const pid = await app.evaluate(() => process.pid);
	const userDataPath = await app.evaluate(({ app: electronApp }) => electronApp.getPath("userData"));
	// 最多等待约 3 分钟的持续空闲探测与调度，另留后台扫描收敛余量。
	await window.waitForTimeout(210_000);
	const samples = await sampleBurst(app, pid, "idle-visible-agent", 3, Date.now(), userDataPath);
	const maximum = Math.max(...samples.map((sample) => sample.workingSetBytes)) / MIB;
	console.log(
		"idle-visible-agent MiB",
		samples.map((sample) => mib(sample.workingSetBytes)),
	);
	expect(maximum).toBeLessThan(IDLE_TARGET_MIB);
	// 缓存回收后仍可读取原会话，未杀进程或丢掉可见消息。
	await expect(window.locator(".message-timeline")).toContainText("流式渲染验证完成");
	await revealHistory(window, bench);
	await openHistory(window, bench.sessions[0]);
});

test(`${process.platform} untouched startup settles below 400 MiB`, async ({ app, window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, {
		timeout: 20_000,
	});
	const pid = await app.evaluate(() => process.pid);
	const profile = await app.evaluate(({ app }) => app.getPath("userData"));
	const start = Date.now();
	await window.waitForTimeout(210_000);
	const samples = await sampleBurst(app, pid, "startup-settled", 3, start, profile);
	console.log(
		"startup-settled MiB",
		samples.map((s) => mib(s.workingSetBytes)),
	);
	expect(Math.max(...samples.map((s) => s.workingSetBytes))).toBeLessThan(IDLE_TARGET_MIB * MIB);
});

test.afterAll(() => {
	if (!BENCH || process.env.PIDECK_E2E_KEEP === "1") return;
	try {
		rmSync(BENCH.project.path, { recursive: true, force: true });
	} catch (error) {
		console.warn(`[memory-benchmark] 清理临时项目失败：${error instanceof Error ? error.message : String(error)}`);
	}
});
