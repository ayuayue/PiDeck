/**
 * ACP 工具配额用量探测（只读 CLI 子进程 + 结构化解析）。
 *
 * 当前支持 Google Antigravity CLI（`agy usage --json`）：
 * - 走固定只读参数 `["usage", "--json"]`，不建会话、不耗 token，直接复用 `agy` 自身登录态与代理配置；
 * - 安全边界：只接受 `settings.acpTools` 里已登记且命中 `supportsAcpToolUsage` 的工具，绝不拼接 shell 字符串；
 * - 子进程必须挂 `error` 监听、限制输出体积、超时 kill，并按 `close`（而非 `exit`）结算，避免丢末块 stdout。
 */
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { supportsAcpToolUsage } from "../../shared/acpToolPresets";
import type { AcpToolConfig } from "../../shared/types/acp";
import type { ProviderUsageCredits, ProviderUsageResult } from "../../shared/types/providerUsage";
import { killAcpProcessTree } from "./AcpProcessHost";

/** 默认自动轮询间隔（分钟）：避免频繁冷启动外部 CLI，与 pi/dsh 默认 5 分钟一致。 */
export const ACP_USAGE_DEFAULT_INTERVAL_MINUTES = 5;

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 128 * 1024;

export interface AcpToolUsageDeps {
	createInvocation: (command: string, args: string[]) => { command: string; args: string[]; shell?: boolean; windowsVerbatimArguments?: boolean };
	createEnv: (tool: AcpToolConfig) => NodeJS.ProcessEnv;
	spawn: (command: string, args: string[], options: { stdio: ["ignore", "pipe", "pipe"]; shell?: boolean; env: NodeJS.ProcessEnv; windowsHide: boolean; windowsVerbatimArguments?: boolean }) => ChildProcess;
	killProcess?: (proc: ChildProcess) => void;
	platform?: NodeJS.Platform;
	fileExists?: (path: string) => boolean;
	timeoutMs?: number;
	now?: () => number;
}

/**
 * Windows 下优先从当前 env.PATH 直接定位原生 `.exe`（如 `agy.exe`），绕开 `cmd.exe /d /s /c` 壳层：
 * 少一层控制台子进程，超时强杀也不易留下孤儿进程；未命中时回退 `createInvocation`（兼容 .cmd/.bat 垫片）。
 */
export function resolveDirectWindowsExecutable(command: string, env: NodeJS.ProcessEnv, options: { platform?: NodeJS.Platform; fileExists?: (path: string) => boolean } = {}): string | undefined {
	if ((options.platform ?? process.platform) !== "win32") return undefined;
	const trimmed = command.trim();
	if (!trimmed || trimmed.startsWith("wsl://")) return undefined;
	const checkExists = options.fileExists ?? existsSync;
	if (/[\\/]/.test(trimmed)) {
		return /\.exe$/i.test(trimmed) && checkExists(trimmed) ? trimmed : undefined;
	}
	if (!/^[\w.-]+$/.test(trimmed)) return undefined;
	const exeName = /\.exe$/i.test(trimmed) ? trimmed : `${trimmed}.exe`;
	const rawPath = env.PATH ?? env.Path ?? "";
	for (const part of rawPath.split(";")) {
		const segment = part.trim();
		const dir = segment.startsWith('"') && segment.endsWith('"') && segment.length > 1 ? segment.slice(1, -1).trim() : segment;
		if (!dir) continue;
		const candidate = win32.join(dir, exeName);
		if (checkExists(candidate)) return candidate;
	}
	return undefined;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function trimNonEmpty(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

/** 窗口名归一到 PiDeck 既有 key（与 providerUsageDisplay 映射同源），未知窗口回退可读名。 */
function normalizeAntigravityWindowKey(bucket: Record<string, unknown>): string {
	const raw = trimNonEmpty(bucket.window)?.toLowerCase() ?? "";
	if (raw === "5h" || raw === "five_hour" || raw === "fivehour") return "fiveHour";
	if (raw === "weekly" || raw === "week" || raw === "7d") return "weekly";
	if (raw === "daily" || raw === "day" || raw === "1d") return "daily";
	if (raw === "monthly" || raw === "month") return "monthly";
	return trimNonEmpty(bucket.name) ?? trimNonEmpty(bucket.id) ?? trimNonEmpty(bucket.window) ?? "window";
}

/** 同组内排序：短窗（5h/日）优先于长窗（周/月），与 PiDeck 其余多窗口供应商一致。 */
function windowSortRank(windowKey: string): number {
	switch (windowKey) {
		case "fiveHour":
			return 0;
		case "daily":
			return 1;
		case "weekly":
			return 2;
		case "monthly":
			return 3;
		default:
			return 10;
	}
}

/** 尝试从 stdout 解析 JSON；允许前后混入诊断/告警文本行（从末尾往前找合法 JSON 对象行）。 */
function parseJsonPayload(stdout: string): Record<string, unknown> | undefined {
	const trimmed = stdout.trim();
	if (!trimmed) return undefined;
	try {
		return asObject(JSON.parse(trimmed));
	} catch {
		// CLI 偶发把提示或告警打到 stdout：按行从后往前找完整 JSON 对象。
	}
	const lines = trimmed.split(/\r?\n/);
	for (let i = lines.length - 1; i >= 0; i -= 1) {
		const line = lines[i]?.trim();
		if (!line || !line.startsWith("{") || !line.endsWith("}")) continue;
		try {
			const parsed = asObject(JSON.parse(line));
			if (parsed) return parsed;
		} catch {
			// 继续向前找。
		}
	}
	return undefined;
}

/**
 * 解析 `agy usage --json` 输出为统一的 `ProviderUsageResult`（纯函数，可单测）。
 *
 * 口径对齐 PiDeck 现有进度条（已用 %）：`remaining_fraction`（0~1 剩余比例）反转为
 * `percent = (1 - remaining_fraction) * 100`；缺失 `remaining_fraction` 的桶按上游语义
 * （agy 1.5.28+ 缺值即省略）跳过，不伪造 0% 或 100%。
 */
export function parseAntigravityUsageOutput(stdout: string, stderr = "", exitCode: number | null = 0, now = Date.now()): ProviderUsageResult {
	const root = parseJsonPayload(stdout);
	const stderrSummary = trimNonEmpty(stderr)?.slice(0, 240);
	if (!root) {
		return {
			success: false,
			error: stderrSummary ?? (exitCode !== 0 && exitCode !== null ? `agy usage exited with code ${exitCode}` : "Unable to parse Antigravity usage output"),
			at: now,
		};
	}

	const status = trimNonEmpty(root.status);
	if (status && status.toUpperCase() !== "SUCCESS") {
		const message = trimNonEmpty(root.error) ?? trimNonEmpty(root.message) ?? stderrSummary ?? `agy usage status: ${status}`;
		return { success: false, error: message.slice(0, 240), at: now };
	}

	const command = asObject(root.command);
	const data = asObject(command?.data);
	const rawGroups = Array.isArray(data?.groups) ? data.groups : [];
	const windows: NonNullable<ProviderUsageCredits["windows"]> = [];

	for (const rawGroup of rawGroups) {
		const group = asObject(rawGroup);
		if (!group) continue;
		const groupName = trimNonEmpty(group.name);
		const groupDescription = trimNonEmpty(group.description);
		const rawBuckets = Array.isArray(group.buckets) ? group.buckets : [];
		const groupEntries: Array<{ rank: number; order: number; window: NonNullable<ProviderUsageCredits["windows"]>[number] }> = [];

		for (let index = 0; index < rawBuckets.length; index += 1) {
			const bucket = asObject(rawBuckets[index]);
			if (!bucket) continue;
			const rawFraction = bucket.remaining_fraction;
			if (typeof rawFraction !== "number" || !Number.isFinite(rawFraction)) continue;
			const clampedFraction = Math.max(0, Math.min(1, rawFraction));
			// 保留一位小数以消除 1 - 0.94 = 0.06000000000000005 类浮点尾差，渲染层再四舍五入取整。
			const usedPercent = Math.round((1 - clampedFraction) * 1000) / 10;
			const key = normalizeAntigravityWindowKey(bucket);
			const resetRaw = trimNonEmpty(bucket.reset_time);
			const resetsAt = resetRaw && Number.isFinite(Date.parse(resetRaw)) ? resetRaw : undefined;
			groupEntries.push({
				rank: windowSortRank(key),
				order: index,
				window: {
					key,
					...(groupName ? { group: groupName } : {}),
					...(groupDescription ? { groupDescription } : {}),
					percent: usedPercent,
					...(resetsAt ? { resetsAt } : {}),
				},
			});
		}

		groupEntries.sort((a, b) => a.rank - b.rank || a.order - b.order);
		for (const entry of groupEntries) windows.push(entry.window);
	}

	if (windows.length === 0) {
		return {
			success: false,
			error: stderrSummary ?? "No quota windows returned by agy usage",
			at: now,
		};
	}

	return {
		success: true,
		kind: "credits",
		credits: { windows },
		intervalMinutes: ACP_USAGE_DEFAULT_INTERVAL_MINUTES,
		at: now,
	};
}

/** 执行 `agy usage --json` 并收集截断后的 stdout/stderr（带超时整树强杀与 error 监听）。 */
function runAntigravityUsageCommand(tool: AcpToolConfig, deps: AcpToolUsageDeps): Promise<{ stdout: string; stderr: string; code: number | null; timedOut?: boolean; spawnError?: string }> {
	const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const baseEnv = deps.createEnv(tool);
	// 只读后台配额轮询默认禁用 agy 自更新：agy 定时自更新会派生独立更新子进程，在 Windows 默认终端下闪现控制台窗口。
	// 上游严格比对字符串 "true"；若调用方/用户显式设置了该环境变量则保留其值。
	const hasDisableAutoUpdate = Object.keys(baseEnv).some((key) => key.toUpperCase() === "AGY_CLI_DISABLE_AUTO_UPDATE" && baseEnv[key] !== undefined);
	const env: NodeJS.ProcessEnv = hasDisableAutoUpdate ? baseEnv : { ...baseEnv, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
	const directExe = resolveDirectWindowsExecutable(tool.command, env, { platform: deps.platform, fileExists: deps.fileExists });
	const invocation = directExe ? { command: directExe, args: ["usage", "--json"], shell: false } : deps.createInvocation(tool.command, ["usage", "--json"]);
	const proc = deps.spawn(invocation.command, invocation.args, {
		stdio: ["ignore", "pipe", "pipe"],
		shell: invocation.shell,
		env,
		windowsHide: true,
		...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
	});
	const killProc = deps.killProcess ?? killAcpProcessTree;

	return new Promise((resolve) => {
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];
		let stdoutBytes = 0;
		let stderrBytes = 0;
		let settled = false;
		let timedOut = false;

		const settle = (value: { stdout: string; stderr: string; code: number | null; timedOut?: boolean; spawnError?: string }) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(value);
		};

		const timer = setTimeout(() => {
			timedOut = true;
			try {
				killProc(proc);
			} catch {
				/* 进程可能已退出 */
			}
			settle({
				stdout: Buffer.concat(stdoutChunks).toString("utf8"),
				stderr: Buffer.concat(stderrChunks).toString("utf8"),
				code: null,
				timedOut: true,
			});
		}, timeoutMs);

		const append = (chunks: Buffer[], currentBytes: number, chunk: Buffer): number => {
			if (currentBytes >= MAX_OUTPUT_BYTES) return currentBytes;
			const remaining = MAX_OUTPUT_BYTES - currentBytes;
			chunks.push(chunk.length <= remaining ? chunk : chunk.subarray(0, remaining));
			return currentBytes + Math.min(chunk.length, remaining);
		};

		proc.stdout?.on("data", (chunk: Buffer) => {
			stdoutBytes = append(stdoutChunks, stdoutBytes, chunk);
		});
		proc.stderr?.on("data", (chunk: Buffer) => {
			stderrBytes = append(stderrChunks, stderrBytes, chunk);
		});

		// 硬规则：未处理的 error 事件会直接崩主进程。
		proc.once("error", (error: Error) => {
			settle({
				stdout: Buffer.concat(stdoutChunks).toString("utf8"),
				stderr: Buffer.concat(stderrChunks).toString("utf8"),
				code: null,
				spawnError: error?.message || "Failed to spawn agy",
			});
		});

		// 用 close 而非 exit：exit 可能早于 stdout 管道排空，close 保证完整拿到末块 JSON。
		proc.once("close", (code) => {
			settle({
				stdout: Buffer.concat(stdoutChunks).toString("utf8"),
				stderr: Buffer.concat(stderrChunks).toString("utf8"),
				code,
				...(timedOut ? { timedOut: true } : {}),
			});
		});
	});
}

/** 按 tool.id 去重并发查询，避免多面板同时刷新重复冷启动 agy 进程。 */
const inFlightUsageQueries = new Map<string, Promise<ProviderUsageResult>>();

/** 查询单个已登记 ACP 工具的账户配额用量。 */
export function fetchAcpToolUsage(tool: AcpToolConfig, deps: AcpToolUsageDeps): Promise<ProviderUsageResult> {
	const now = deps.now ?? Date.now;
	if (!supportsAcpToolUsage(tool)) {
		return Promise.resolve({ success: false, provider: tool.id, error: "ACP tool does not support usage query", at: now() });
	}
	const existing = inFlightUsageQueries.get(tool.id);
	if (existing) return existing;

	const task = runAntigravityUsageCommand(tool, deps)
		.then((outcome): ProviderUsageResult => {
			if (outcome.timedOut) {
				return { success: false, provider: tool.id, error: "Timed out querying agy usage", at: now() };
			}
			if (outcome.spawnError) {
				return { success: false, provider: tool.id, error: outcome.spawnError, at: now() };
			}
			return { ...parseAntigravityUsageOutput(outcome.stdout, outcome.stderr, outcome.code, now()), provider: tool.id };
		})
		.finally(() => {
			inFlightUsageQueries.delete(tool.id);
		});

	inFlightUsageQueries.set(tool.id, task);
	return task;
}
