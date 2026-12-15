#!/usr/bin/env node
/**
 * 双 Pi 离线并发大历史恢复验证（Windows 优先）。
 *
 * 目的：把 `scripts/benchmark-pi-history.mjs --json` 作为两个彼此独立的子任务同时启动，
 * 让两个真实 pi 1.10.0 进程各加载一份 2000 轮合成会话，并验证：
 *   - 两边恢复的消息数、entry 数、内容哈希一致且与生成内容一致；
 *   - 两个「2000 轮（非基线）」pi 子进程在同一时间段内都确实存活；
 *   - 同一采样时点两个 pi 进程当前 WorkingSet 之和的峰值。
 *
 * 内存口径（重要）：
 *   - combinedWorkingSetPeak = max over samples( WorkingSet(A, t) + WorkingSet(B, t) )，
 *     每个样本里两个进程几乎同时读取；不是把两个进程各自的 lifetime PeakWorkingSet 相加。
 *   - 每进程的 PeakWorkingSetSize 只作参考列出，绝不参与合计。
 *   - 只覆盖两个 pi 进程，不含 Electron/PiDeck、宿主进程树或共享页去重（不是 PSS）。
 *
 * 隔离与安全：
 *   - 复用原脚本的离线参数：不发 prompt、不调用模型、`--offline`、空 agent/session 目录；
 *   - 不启动 Electron，不读取真实用户配置/凭据；子进程环境由原脚本剥离凭据；
 *   - 只用预加载补丁记录「原脚本自己 spawn 的 pi 子进程」PID，不做 CIM 或全进程命令行扫描；
 *   - 采样只针对上面记录的两个 PID（Koffi 调用 psapi!GetProcessMemoryInfo；Windows 无 Koffi
 *     时退回定向 `Get-Process -Id`）。运行结束删除本脚本的临时目录。
 *
 * 用法：
 *   node scripts/benchmark-pi-concurrent.mjs
 *   node scripts/benchmark-pi-concurrent.mjs --turns=2000 --sample-ms=200 --out=.tmp/memory-benchmark/pi-concurrent.json
 *   node scripts/benchmark-pi-concurrent.mjs --json
 *
 * 退出码：0 = 两边恢复校验与重叠/内存证据均通过；1 = 任一项失败或重叠无法证明；2 = 参数/环境错误。
 *
 * 注意：这是离线双进程并发，不是在线模型并发，也不是 PiDeck/Electron 整树内存。
 */

import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHILD_SCRIPT = path.join(PROJECT_ROOT, "scripts", "benchmark-pi-history.mjs");
const EXPECTED_PI_VERSION = "1.10.0";
const DEFAULT_TURNS = 2000;
const DEFAULT_CONTENT_BYTES = 768;
const DEFAULT_SAMPLE_MS = 200;
const DEFAULT_TIMEOUT_MS = 300_000;
const PID_WAIT_MS = 60_000;
const MAX_CHILD_CAPTURE_BYTES = 16 * 1024 * 1024;
const MIN_CO_ALIVE_SAMPLES = 3;
const MIN_CO_ALIVE_SPAN_MS = 500;

const argv = process.argv.slice(2);

if (argv.includes("--help") || argv.includes("-h")) {
	console.log(usage());
	process.exit(0);
}

let options;
try {
	options = {
		turns: parsePositiveInt(readOption("--turns") ?? DEFAULT_TURNS, "--turns"),
		contentBytes: parsePositiveInt(readOption("--content-bytes") ?? DEFAULT_CONTENT_BYTES, "--content-bytes"),
		sampleMs: parsePositiveInt(readOption("--sample-ms") ?? DEFAULT_SAMPLE_MS, "--sample-ms"),
		timeoutMs: parsePositiveInt(readOption("--timeout-ms") ?? DEFAULT_TIMEOUT_MS, "--timeout-ms"),
		piCli: readOption("--pi"),
		nodeBin: readOption("--node"),
		out: readOption("--out"),
		allowVersionMismatch: argv.includes("--allow-version-mismatch"),
		keepTemp: argv.includes("--keep-temp"),
		jsonOnly: argv.includes("--json"),
	};
	if (options.sampleMs < 20) throw new Error("--sample-ms must be >= 20");
	if (options.timeoutMs < 30_000) throw new Error("--timeout-ms must be >= 30000");
} catch (error) {
	console.error(`[concurrent] ${error instanceof Error ? error.message : String(error)}`);
	process.exit(2);
}

if (!existsSync(CHILD_SCRIPT)) {
	console.error(`[concurrent] child benchmark not found: ${CHILD_SCRIPT}`);
	process.exit(2);
}

const tempRoot = mkdtempSync(path.join(PROJECT_ROOT, ".pi-concurrent-bench-"));
const preloadPath = path.join(tempRoot, "capture-pi-pid.cjs");
writeFileSync(preloadPath, buildPreloadSource());

const startedAtEpochMs = Date.now();
const t0 = performance.now();
const ownedChildren = [];
const ownedPids = new Set();
let activeSampler = null;
let cleanedUp = false;
let timedOut = false;

process.once("SIGINT", () => shutdown(130));
process.once("SIGTERM", () => shutdown(143));
process.once("exit", () => cleanupTemp());

function shutdown(code) {
	killOwned();
	cleanupTemp();
	process.exit(code);
}

function cleanupTemp() {
	if (cleanedUp) return;
	cleanedUp = true;
	if (options.keepTemp) {
		console.error(`[concurrent] --keep-temp: leaving ${tempRoot}`);
		return;
	}
	try {
		rmSync(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
	} catch (error) {
		console.error(`[concurrent] failed to remove ${tempRoot}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

/** 只终止本脚本创建/记录的进程；绝不按名字或端口杀进程。 */
function killOwned() {
	for (const pid of [...ownedPids]) {
		try {
			process.kill(pid);
		} catch {}
	}
	for (const record of ownedChildren) {
		try {
			record.child.kill();
		} catch {}
	}
}

function killPiPids() {
	for (const pid of [...ownedPids]) {
		try {
			process.kill(pid);
		} catch {}
	}
}

function parsePositiveInt(raw, flag) {
	const value = Number(raw);
	if (!Number.isInteger(value) || value <= 0) throw new Error(`${flag} must be a positive integer`);
	return value;
}

function readOption(flag) {
	const prefix = `${flag}=`;
	const withEquals = argv.find((arg) => arg.startsWith(prefix));
	if (withEquals) return withEquals.slice(prefix.length);
	const index = argv.indexOf(flag);
	return index >= 0 ? argv[index + 1] : undefined;
}

function usage() {
	return `Dual-pi offline concurrent history-recovery validation

Usage:
  node scripts/benchmark-pi-concurrent.mjs [options]

Options:
  --turns=<n>          Turns loaded by each pi process (default: ${DEFAULT_TURNS})
  --content-bytes=<n>  Padding bytes per synthetic message (default: ${DEFAULT_CONTENT_BYTES})
  --sample-ms=<n>      Memory sampling interval (default: ${DEFAULT_SAMPLE_MS})
  --timeout-ms=<n>     Overall timeout for both child benchmarks (default: ${DEFAULT_TIMEOUT_MS})
  --pi=<path>          Forwarded to benchmark-pi-history.mjs
  --node=<path>        Forwarded to benchmark-pi-history.mjs
  --allow-version-mismatch  Forwarded to benchmark-pi-history.mjs
  --keep-temp          Keep this script's temp workspace (debug only)
  --json               Print only the machine-readable report
  --out=<path>         Also write the full JSON report to this path
  -h, --help           Show this help
`;
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function mib(bytes) {
	return bytes === null || bytes === undefined ? "n/a" : (bytes / (1024 * 1024)).toFixed(1);
}

function shortHash(hash) {
	return typeof hash === "string" && hash.length > 16 ? `${hash.slice(0, 16)}…` : (hash ?? "n/a");
}

function log(line = "") {
	if (!options.jsonOnly) console.log(line);
}

// ---------------------------------------------------------------------------
// Preload: record only the pi processes spawned by our own benchmark children.
// ---------------------------------------------------------------------------

function buildPreloadSource() {
	return `"use strict";
const childProcess = require("node:child_process");
const fs = require("node:fs");
const nodeModule = require("node:module");
const pidFile = process.env.PIDECK_BENCH_PID_FILE;
const marker = process.env.PIDECK_BENCH_SESSION_MARKER || "session-2000-r";
const originalSpawn = childProcess.spawn;

childProcess.spawn = function captureSpawn(command, args) {
	const child = originalSpawn.apply(this, arguments);
	try {
		const argv = Array.isArray(args) ? args : [];
		const sessionArg = argv.find((arg) => typeof arg === "string" && arg.includes(marker)) || null;
		if (pidFile && sessionArg && child && Number.isInteger(child.pid) && child.pid > 0) {
			fs.appendFileSync(pidFile, JSON.stringify({ pid: child.pid, at: Date.now(), command, sessionArg }) + "\\n");
		}
	} catch {}
	return child;
};

nodeModule.syncBuiltinESMExports();
`;
}

// ---------------------------------------------------------------------------
// Child benchmark processes
// ---------------------------------------------------------------------------

function spawnBenchmark(side) {
	const pidFile = path.join(tempRoot, `pi-pid-${side}.jsonl`);
	const childArgs = ["--require", preloadPath, CHILD_SCRIPT, "--json", `--turns=${options.turns}`, "--rounds=1", `--content-bytes=${options.contentBytes}`];
	if (options.piCli) childArgs.push(`--pi=${options.piCli}`);
	if (options.nodeBin) childArgs.push(`--node=${options.nodeBin}`);
	if (options.allowVersionMismatch) childArgs.push("--allow-version-mismatch");

	const env = {
		...process.env,
		PIDECK_BENCH_PID_FILE: pidFile,
		PIDECK_BENCH_SESSION_MARKER: `session-${options.turns}-r`,
	};

	const child = spawn(process.execPath, childArgs, {
		cwd: PROJECT_ROOT,
		env,
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});

	const record = {
		side,
		pidFile,
		child,
		childArgs,
		displayCommand: ["node", "scripts/benchmark-pi-history.mjs", "--json", `--turns=${options.turns}`, "--rounds=1", `--content-bytes=${options.contentBytes}`].join(" "),
		stdout: "",
		stderr: "",
		stdoutBytes: 0,
		stderrBytes: 0,
		spawnedAtEpochMs: Date.now(),
		spawnError: null,
		finalized: false,
		exitInfo: null,
		parsed: null,
		parseError: null,
	};

	child.stdout.on("data", (chunk) => {
		record.stdoutBytes += chunk.length;
		if (record.stdout.length < MAX_CHILD_CAPTURE_BYTES) record.stdout += chunk.toString("utf8");
	});
	child.stderr.on("data", (chunk) => {
		record.stderrBytes += chunk.length;
		if (record.stderr.length < 64 * 1024) record.stderr += chunk.toString("utf8");
	});

	record.exit = new Promise((resolve) => {
		let settled = false;
		const finish = (value) => {
			if (settled) return;
			settled = true;
			record.finalized = true;
			record.exitInfo = value;
			resolve(value);
		};
		child.once("close", (code, signal) => finish({ code, signal, atMs: Math.round(performance.now() - t0) }));
		child.once("error", (error) => {
			record.spawnError = error instanceof Error ? error.message : String(error);
			finish({ code: null, signal: null, error: record.spawnError, atMs: Math.round(performance.now() - t0) });
		});
	});

	ownedChildren.push(record);
	return record;
}

function readPidRecord(file) {
	try {
		const lines = readFileSync(file, "utf8")
			.split(/\r?\n/)
			.filter((line) => line.trim());
		for (let index = lines.length - 1; index >= 0; index -= 1) {
			try {
				const record = JSON.parse(lines[index]);
				if (Number.isInteger(record.pid) && record.pid > 0) return record;
			} catch {}
		}
	} catch {}
	return null;
}

async function waitForPiPid(record) {
	const deadline = performance.now() + PID_WAIT_MS;
	for (;;) {
		const found = readPidRecord(record.pidFile);
		if (found) {
			ownedPids.add(found.pid);
			return { ...found, observedAtMs: Math.round(performance.now() - t0), childExitedBeforeObserved: record.finalized };
		}
		if (record.finalized) {
			const last = readPidRecord(record.pidFile);
			if (last) {
				ownedPids.add(last.pid);
				return { ...last, observedAtMs: Math.round(performance.now() - t0), childExitedBeforeObserved: true };
			}
			return null;
		}
		if (performance.now() > deadline) return null;
		await sleep(25);
	}
}

// ---------------------------------------------------------------------------
// Memory probes (targeted PIDs only)
// ---------------------------------------------------------------------------

function createProbe() {
	if (process.platform === "win32") return tryCreateKoffiProbe() ?? createPowerShellProbe();
	if (process.platform === "linux") return createProcProbe();
	return createPsProbe();
}

function tryCreateKoffiProbe() {
	try {
		const require = createRequire(import.meta.url);
		const koffi = require("koffi");
		const kernel32 = koffi.load("kernel32.dll");
		const psapi = koffi.load("psapi.dll");
		const counters = koffi.struct("PROCESS_MEMORY_COUNTERS", {
			cb: "uint32",
			PageFaultCount: "uint32",
			PeakWorkingSetSize: "size_t",
			WorkingSetSize: "size_t",
			QuotaPeakPagedPoolUsage: "size_t",
			QuotaPagedPoolUsage: "size_t",
			QuotaPeakNonPagedPoolUsage: "size_t",
			QuotaNonPagedPoolUsage: "size_t",
			PagefileUsage: "size_t",
			PeakPagefileUsage: "size_t",
		});
		const countersSize = koffi.sizeof(counters);
		const OpenProcess = kernel32.func("void *OpenProcess(uint32, bool, uint32)");
		const GetProcessMemoryInfo = psapi.func("bool GetProcessMemoryInfo(void *, _Out_ PROCESS_MEMORY_COUNTERS *, uint32)");
		const CloseHandle = kernel32.func("bool CloseHandle(void *)");
		const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

		return {
			kind: "koffi:psapi!GetProcessMemoryInfo",
			sample(pids) {
				const results = [];
				for (const pid of pids) {
					let handle = null;
					try {
						handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
						if (!handle) {
							results.push({ pid, alive: false });
							continue;
						}
						const data = { cb: countersSize };
						if (!GetProcessMemoryInfo(handle, data, countersSize)) {
							results.push({ pid, alive: true, rss: null, peakRss: null, privateBytes: null });
							continue;
						}
						results.push({
							pid,
							alive: true,
							rss: Number(data.WorkingSetSize),
							peakRss: Number(data.PeakWorkingSetSize),
							privateBytes: Number(data.PagefileUsage),
						});
					} catch {
						results.push({ pid, alive: false, error: "probe failure" });
					} finally {
						if (handle) {
							try {
								CloseHandle(handle);
							} catch {}
						}
					}
				}
				return results;
			},
		};
	} catch {
		return null;
	}
}

function createPowerShellProbe() {
	return {
		kind: "Get-Process (targeted -Id)",
		async sample(pids) {
			const script = `$ids = @(${pids.join(",")}); Get-Process -Id $ids -ErrorAction SilentlyContinue | ForEach-Object { "{0} {1} {2} {3}" -f $_.Id, $_.WorkingSet64, $_.PeakWorkingSet64, $_.PrivateMemorySize64 }`;
			try {
				const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
					encoding: "utf8",
					timeout: 20_000,
					windowsHide: true,
				});
				const found = new Map();
				for (const line of stdout.trim().split(/\r?\n/)) {
					if (!line.trim()) continue;
					const [pid, rss, peakRss, privateBytes] = line.trim().split(/\s+/).map(Number);
					if (Number.isInteger(pid) && pid > 0) {
						found.set(pid, { pid, alive: true, rss: rss || null, peakRss: peakRss || null, privateBytes: privateBytes || null });
					}
				}
				return pids.map((pid) => found.get(pid) ?? { pid, alive: false });
			} catch {
				return pids.map((pid) => ({ pid, alive: false, error: "Get-Process failed" }));
			}
		},
	};
}

function createProcProbe() {
	return {
		kind: "/proc/<pid>/status",
		sample(pids) {
			return pids.map((pid) => {
				try {
					const status = readFileSync(`/proc/${pid}/status`, "utf8");
					const read = (key) => {
						const match = status.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB$`, "m"));
						return match ? Number(match[1]) * 1024 : null;
					};
					return { pid, alive: true, rss: read("VmRSS"), peakRss: read("VmHWM"), privateBytes: null };
				} catch {
					return { pid, alive: false };
				}
			});
		},
	};
}

function createPsProbe() {
	return {
		kind: "ps -o pid=,rss=",
		async sample(pids) {
			try {
				const { stdout } = await execFileAsync("ps", ["-p", pids.join(","), "-o", "pid=,rss="], { encoding: "utf8", timeout: 10_000 });
				const found = new Map();
				for (const line of stdout.trim().split(/\r?\n/)) {
					const [pid, rssKb] = line.trim().split(/\s+/).map(Number);
					if (Number.isInteger(pid) && Number.isFinite(rssKb)) found.set(pid, { pid, alive: true, rss: rssKb * 1024, peakRss: null, privateBytes: null });
				}
				return pids.map((pid) => found.get(pid) ?? { pid, alive: false });
			} catch {
				return pids.map((pid) => ({ pid, alive: false, error: "ps failed" }));
			}
		},
	};
}

function startSampler(pids) {
	const probe = createProbe();
	const samples = [];
	const perPid = new Map(pids.map((pid) => [pid, { pid, aliveSamples: 0, maxWorkingSetBytes: null, lifetimePeakWorkingSetBytes: null, lastPrivateBytes: null }]));
	const stats = {
		probe: probe.kind,
		samples,
		perPid,
		sampleCount: 0,
		coAliveCount: 0,
		firstCoAliveMs: null,
		lastCoAliveMs: null,
		coAliveSpanMs: null,
		peakSum: null,
		peakPrivateSum: null,
	};
	let stopRequested = false;

	const loop = (async () => {
		while (!stopRequested) {
			const readStarted = performance.now();
			let readings;
			try {
				readings = await probe.sample(pids);
			} catch {
				readings = pids.map((pid) => ({ pid, alive: false, error: "sample failed" }));
			}
			const readEnded = performance.now();
			const [a, b] = readings;
			const bothAlive = Boolean(a?.alive && b?.alive);
			const sumRss = bothAlive && Number.isFinite(a.rss) && Number.isFinite(b.rss) ? a.rss + b.rss : null;
			const sumPrivate = bothAlive && Number.isFinite(a.privateBytes) && Number.isFinite(b.privateBytes) ? a.privateBytes + b.privateBytes : null;
			const sample = {
				atMs: Math.round(readStarted - t0),
				interReadMs: Math.round((readEnded - readStarted) * 10) / 10,
				a,
				b,
				bothAlive,
				sumRssBytes: sumRss,
				sumPrivateBytes: sumPrivate,
			};
			samples.push(sample);
			stats.sampleCount = samples.length;

			if (bothAlive) {
				stats.coAliveCount += 1;
				if (stats.firstCoAliveMs === null) stats.firstCoAliveMs = sample.atMs;
				stats.lastCoAliveMs = sample.atMs;
			}
			if (sumRss !== null && (stats.peakSum === null || sumRss > stats.peakSum.sumRssBytes)) {
				stats.peakSum = {
					atMs: sample.atMs,
					interReadMs: sample.interReadMs,
					aRssBytes: a.rss,
					bRssBytes: b.rss,
					sumRssBytes: sumRss,
					aPeakRssBytes: a.peakRss,
					bPeakRssBytes: b.peakRss,
				};
			}
			if (sumPrivate !== null && (stats.peakPrivateSum === null || sumPrivate > stats.peakPrivateSum.sumPrivateBytes)) {
				stats.peakPrivateSum = { atMs: sample.atMs, sumPrivateBytes: sumPrivate };
			}
			for (const reading of readings) {
				const entry = perPid.get(reading.pid);
				if (!entry || !reading.alive) continue;
				entry.aliveSamples += 1;
				if (Number.isFinite(reading.rss)) entry.maxWorkingSetBytes = Math.max(entry.maxWorkingSetBytes ?? 0, reading.rss);
				if (Number.isFinite(reading.peakRss)) entry.lifetimePeakWorkingSetBytes = Math.max(entry.lifetimePeakWorkingSetBytes ?? 0, reading.peakRss);
				if (Number.isFinite(reading.privateBytes)) entry.lastPrivateBytes = reading.privateBytes;
			}

			if (!a?.alive && !b?.alive) break;
			if (stopRequested) break;
			await sleep(options.sampleMs);
		}
	})();

	return {
		stats,
		async stop() {
			stopRequested = true;
			await loop;
			stats.coAliveSpanMs = stats.firstCoAliveMs === null ? null : stats.lastCoAliveMs - stats.firstCoAliveMs;
			return stats;
		},
	};
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

function buildVerification({ recA, recB, pidAInfo, pidBInfo, memory, timedOut }) {
	const checks = [];
	const add = (name, ok, detail = null) => checks.push({ name, ok: ok === true, detail });

	add("no overall timeout", !timedOut);

	const sides = [
		{ side: "A", rec: recA, pidInfo: pidAInfo },
		{ side: "B", rec: recB, pidInfo: pidBInfo },
	];
	const runs = {};

	for (const { side, rec, pidInfo } of sides) {
		add(`${side}: benchmark child exit code 0`, rec.exitInfo?.code === 0, rec.exitInfo);
		add(`${side}: pi PID captured for the ${options.turns}-turn (non-baseline) run`, Number.isInteger(pidInfo?.pid) && pidInfo.pid > 0, pidInfo ? { pid: pidInfo.pid, spawnedAtEpochMs: pidInfo.at, sessionArg: pidInfo.sessionArg } : null);
		const report = rec.parsed;
		add(`${side}: JSON report parsed`, Boolean(report), rec.parseError ? { error: rec.parseError } : null);
		if (!report) continue;

		add(`${side}: report.verified`, report.verified === true, { verified: report.verified, runs: Array.isArray(report.runs) ? report.runs.length : null });
		add(`${side}: pi version ${EXPECTED_PI_VERSION}`, options.allowVersionMismatch ? typeof report.pi?.version === "string" : report.pi?.version === EXPECTED_PI_VERSION, report.pi ?? null);
		add(`${side}: credentials stripped`, report.isolation?.credentialsStripped === true, report.isolation?.credentialsStripped);
		add(`${side}: no network requests`, report.isolation?.networkRequests === "none (no prompt sent; --offline + PI_OFFLINE=1)", report.isolation?.networkRequests);

		const run = Array.isArray(report.runs) ? report.runs.find((item) => item?.turns === options.turns) : null;
		runs[side] = run;
		add(`${side}: ${options.turns}-turn run present`, Boolean(run), Array.isArray(report.runs) ? { turns: report.runs.map((item) => item?.turns) } : null);
		if (!run) continue;

		const expectedMessages = options.turns * 3;
		add(
			`${side}: run verified`,
			run.verified === true,
			(run.verification ?? []).filter((check) => !check.ok),
		);
		add(`${side}: get_messages count`, run.messageCount === expectedMessages, { actual: run.messageCount, expected: expectedMessages });
		add(`${side}: get_state messageCount`, run.stateMessageCount === expectedMessages, { actual: run.stateMessageCount, expected: expectedMessages });
		add(`${side}: get_entries message count`, run.entryCount >= expectedMessages, { actual: run.entryCount, expected: expectedMessages });
		add(`${side}: recovered text hash == synthetic content hash`, run.messagesHash === run.contentSha256, { messagesHash: run.messagesHash, contentSha256: run.contentSha256 });
		add(`${side}: entries text hash == synthetic content hash`, run.entriesHash === run.contentSha256, { entriesHash: run.entriesHash, contentSha256: run.contentSha256 });
		add(`${side}: RPC protocol errors 0`, run.protocolErrors === 0, run.protocolErrors);
		add(`${side}: non-message entries reported`, Number.isInteger(run.nonMessageEntries) && run.nonMessageEntries >= 0, run.nonMessageEntries);
	}

	const aRun = runs.A;
	const bRun = runs.B;
	if (aRun && bRun) {
		add("cross: contentSha256 A == B", aRun.contentSha256 === bRun.contentSha256, { a: aRun.contentSha256, b: bRun.contentSha256 });
		add("cross: messagesHash A == B", aRun.messagesHash === bRun.messagesHash, { a: aRun.messagesHash, b: bRun.messagesHash });
		add("cross: entriesHash A == B", aRun.entriesHash === bRun.entriesHash, { a: aRun.entriesHash, b: bRun.entriesHash });
		add("cross: message counts equal", aRun.messageCount === bRun.messageCount, { a: aRun.messageCount, b: bRun.messageCount });
	}

	const pidA = pidAInfo?.pid;
	const pidB = pidBInfo?.pid;
	add("overlap: distinct target pi PIDs", Number.isInteger(pidA) && Number.isInteger(pidB) && pidA !== pidB, { a: pidA ?? null, b: pidB ?? null });
	add(`overlap: both pi processes alive in >= ${MIN_CO_ALIVE_SAMPLES} samples`, (memory?.coAliveCount ?? 0) >= MIN_CO_ALIVE_SAMPLES, { coAliveCount: memory?.coAliveCount ?? 0 });
	add(`overlap: simultaneous-life span >= ${MIN_CO_ALIVE_SPAN_MS} ms`, (memory?.coAliveSpanMs ?? 0) >= MIN_CO_ALIVE_SPAN_MS, { coAliveSpanMs: memory?.coAliveSpanMs ?? null });
	add("memory: both pids sampled alive", (memory?.perPid?.get(pidA)?.aliveSamples ?? 0) >= MIN_CO_ALIVE_SAMPLES && (memory?.perPid?.get(pidB)?.aliveSamples ?? 0) >= MIN_CO_ALIVE_SAMPLES, {
		a: memory?.perPid?.get(pidA)?.aliveSamples ?? 0,
		b: memory?.perPid?.get(pidB)?.aliveSamples ?? 0,
	});
	add("memory: combined working-set peak sampled", (memory?.peakSum?.sumRssBytes ?? 0) > 0, memory?.peakSum ?? null);
	add("memory: peak sample reads both processes within 1 s", (memory?.peakSum?.interReadMs ?? Number.POSITIVE_INFINITY) <= 1000, {
		interReadMs: memory?.peakSum?.interReadMs ?? null,
		probe: memory?.probe ?? null,
	});
	add("memory: combined peak is the sum of both current values in one sample", Boolean(memory?.peakSum) && memory.peakSum.sumRssBytes === memory.peakSum.aRssBytes + memory.peakSum.bRssBytes, memory?.peakSum ?? null);

	return checks;
}

function buildMemoryReport(memory, pidAInfo, pidBInfo) {
	if (!memory) {
		return {
			method: "Point-in-time samples of the two target pi PIDs; combined working set is the sum of their current working sets in the same sample.",
			probe: null,
			sampleIntervalMs: options.sampleMs,
			sampleCount: 0,
			coAliveSamples: 0,
			coAliveSpanMs: null,
			combinedWorkingSetPeakBytes: null,
			combinedWorkingSetPeakMiB: null,
			combinedPrivateCommitPeakBytes: null,
			peakSample: null,
			perProcessReference: null,
			samples: [],
		};
	}
	return {
		method: "Point-in-time samples of WorkingSetSize for pi A and pi B; combinedWorkingSetPeak = max over samples(sum of both current WorkingSetSize values in that sample). Per-process lifetime peaks are reference-only and are never summed. Shared pages between the two processes are counted twice; this is not PSS.",
		probe: memory.probe,
		sampleIntervalMs: options.sampleMs,
		sampleCount: memory.sampleCount,
		coAliveSamples: memory.coAliveCount,
		coAliveSpanMs: memory.coAliveSpanMs,
		firstCoAliveMs: memory.firstCoAliveMs,
		lastCoAliveMs: memory.lastCoAliveMs,
		combinedWorkingSetPeakBytes: memory.peakSum?.sumRssBytes ?? null,
		combinedWorkingSetPeakMiB: memory.peakSum ? Number(mib(memory.peakSum.sumRssBytes)) : null,
		combinedPrivateCommitPeakBytes: memory.peakPrivateSum?.sumPrivateBytes ?? null,
		combinedPrivateCommitPeakMiB: memory.peakPrivateSum ? Number(mib(memory.peakPrivateSum.sumPrivateBytes)) : null,
		peakSample: memory.peakSum
			? {
					atMs: memory.peakSum.atMs,
					interReadMs: memory.peakSum.interReadMs,
					aPid: pidAInfo?.pid ?? null,
					bPid: pidBInfo?.pid ?? null,
					aRssBytes: memory.peakSum.aRssBytes,
					bRssBytes: memory.peakSum.bRssBytes,
					sumRssBytes: memory.peakSum.sumRssBytes,
					aPeakWorkingSetBytes: memory.peakSum.aPeakRssBytes,
					bPeakWorkingSetBytes: memory.peakSum.bPeakRssBytes,
				}
			: null,
		perProcessReference: {
			note: "Reference only. These per-process lifetime peaks are not summed anywhere in this report.",
			a: memory.perPid.get(pidAInfo?.pid) ?? null,
			b: memory.perPid.get(pidBInfo?.pid) ?? null,
		},
		samples: memory.samples,
	};
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function reproducibleCommand() {
	const parts = ["node", "scripts/benchmark-pi-concurrent.mjs", `--turns=${options.turns}`, `--content-bytes=${options.contentBytes}`, `--sample-ms=${options.sampleMs}`];
	if (options.out) parts.push(`--out=${options.out}`);
	return parts.join(" ");
}

async function main() {
	log("Dual-pi offline concurrent history-recovery validation");
	log(`child: ${CHILD_SCRIPT}`);
	log(`scope: 2 independent real pi processes; ${options.turns} synthetic turns each; offline; no Electron; no prompt/model/network`);
	log(`sampling: targeted PIDs only, every ${options.sampleMs} ms; combined WS is a same-sample sum, never a sum of per-process peaks`);
	log("");

	const recA = spawnBenchmark("A");
	const recB = spawnBenchmark("B");
	log(`[spawn] A=${recA.child.pid} B=${recB.child.pid} (benchmark drivers)`);

	const timeoutTimer = setTimeout(() => {
		timedOut = true;
		console.error(`[concurrent] overall timeout after ${options.timeoutMs} ms; terminating only this run's pi children`);
		killPiPids();
		setTimeout(() => {
			for (const record of ownedChildren) {
				try {
					record.child.kill();
				} catch {}
			}
		}, 10_000);
	}, options.timeoutMs);

	const [pidAInfo, pidBInfo] = await Promise.all([waitForPiPid(recA), waitForPiPid(recB)]);
	if (pidAInfo) log(`[pid] A pi ${pidAInfo.pid} (${path.basename(pidAInfo.sessionArg ?? "")})`);
	else console.error("[concurrent] A: no non-baseline pi PID was captured");
	if (pidBInfo) log(`[pid] B pi ${pidBInfo.pid} (${path.basename(pidBInfo.sessionArg ?? "")})`);
	else console.error("[concurrent] B: no non-baseline pi PID was captured");

	if (pidAInfo && pidBInfo && pidAInfo.pid !== pidBInfo.pid) {
		activeSampler = startSampler([pidAInfo.pid, pidBInfo.pid]);
	}

	await Promise.all([recA.exit, recB.exit]);
	clearTimeout(timeoutTimer);

	const memory = activeSampler ? await activeSampler.stop() : null;
	activeSampler = null;

	for (const record of [recA, recB]) {
		try {
			record.parsed = record.stdout.trim() ? JSON.parse(record.stdout) : null;
			if (!record.parsed) record.parseError = "empty stdout";
		} catch (error) {
			record.parsed = null;
			record.parseError = error instanceof Error ? error.message : String(error);
		}
	}

	const checks = buildVerification({ recA, recB, pidAInfo, pidBInfo, memory, timedOut });
	const failed = checks.filter((check) => !check.ok);
	const verified = failed.length === 0;
	const elapsedMs = Math.round(performance.now() - t0);

	const report = {
		kind: "dual-pi-offline-concurrent-history-recovery",
		scope: {
			offline: true,
			onlineConcurrency: false,
			wholeTree: false,
			electron: false,
			note: "Two independent real pi RPC processes, each loading its own synthetic session in an isolated temp HOME/agent/session dir. No prompt is sent and no model/network request is made. Memory covers only the two pi processes, not PiDeck/Electron or a process tree.",
		},
		command: reproducibleCommand(),
		startedAt: new Date(startedAtEpochMs).toISOString(),
		elapsedMs,
		config: {
			turns: options.turns,
			contentBytes: options.contentBytes,
			sampleMs: options.sampleMs,
			roundsPerChild: 1,
			baselinePerChild: true,
			targetRun: `turns-${options.turns} (non-baseline)`,
			note: "The reused script always adds its empty-session baseline first; only the non-baseline run and its pi PID are counted/sampled.",
		},
		environment: {
			platform: process.platform,
			release: os.release(),
			arch: process.arch,
			node: process.version,
			nodeBin: process.execPath,
			cpus: os.cpus().length,
			totalMemBytes: os.totalmem(),
		},
		children: {
			a: {
				driverPid: recA.child.pid ?? null,
				exit: recA.exitInfo,
				spawnError: recA.spawnError,
				command: recA.displayCommand,
				pi: pidAInfo ? { pid: pidAInfo.pid, spawnedAtEpochMs: pidAInfo.at, sessionArg: pidAInfo.sessionArg } : null,
				stderr: recA.stderr || null,
				report: recA.parsed,
				parseError: recA.parseError,
			},
			b: {
				driverPid: recB.child.pid ?? null,
				exit: recB.exitInfo,
				spawnError: recB.spawnError,
				command: recB.displayCommand,
				pi: pidBInfo ? { pid: pidBInfo.pid, spawnedAtEpochMs: pidBInfo.at, sessionArg: pidBInfo.sessionArg } : null,
				stderr: recB.stderr || null,
				report: recB.parsed,
				parseError: recB.parseError,
			},
		},
		verification: { checks, verified, failedCount: failed.length, totalCount: checks.length },
		memory: buildMemoryReport(memory, pidAInfo, pidBInfo),
		limitations: [
			"Offline dual-process history recovery only; not online/model concurrency.",
			"Working-set sums count shared pages twice and are not PSS.",
			"Only the two pi processes are measured; Electron/PiDeck and the rest of the process tree are out of scope.",
			"Timing can be affected by other work on the machine; counts, hashes and the overlap evidence are the acceptance criteria.",
		],
		verified,
		failures: failed,
	};

	cleanupTemp();

	if (options.out) {
		const outPath = path.resolve(options.out);
		mkdirSync(path.dirname(outPath), { recursive: true });
		writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
		log(`report: ${outPath}`);
	}

	if (options.jsonOnly) {
		console.log(JSON.stringify(report, null, 2));
	} else {
		printSummary(report);
	}

	process.exitCode = verified ? 0 : 1;
}

function printSummary(report) {
	const aRun = report.children.a.report?.runs?.find((run) => run?.turns === options.turns);
	const bRun = report.children.b.report?.runs?.find((run) => run?.turns === options.turns);
	const peak = report.memory.peakSample;
	const perA = report.memory.perProcessReference?.a;
	const perB = report.memory.perProcessReference?.b;
	console.log("");
	console.log(`scope:      offline, 2 independent pi processes, ${options.turns} turns each (not online, not whole-tree)`);
	console.log(`pi:         A ${report.children.a.report?.pi?.version ?? "n/a"} pid ${report.children.a.pi?.pid ?? "n/a"}; B ${report.children.b.report?.pi?.version ?? "n/a"} pid ${report.children.b.pi?.pid ?? "n/a"}`);
	console.log(`recovery:   A ${aRun?.messageCount ?? "n/a"} msgs / ${aRun?.entryCount ?? "n/a"} entries, hash ${shortHash(aRun?.messagesHash)}, B ${bRun?.messageCount ?? "n/a"} msgs / ${bRun?.entryCount ?? "n/a"} entries, hash ${shortHash(bRun?.messagesHash)}`);
	console.log(`overlap:    both alive in ${report.memory.coAliveSamples} samples across ${report.memory.coAliveSpanMs ?? "n/a"} ms (first ${report.memory.firstCoAliveMs ?? "n/a"} ms, last ${report.memory.lastCoAliveMs ?? "n/a"} ms)`);
	console.log(`memory:     combined working-set peak ${report.memory.combinedWorkingSetPeakMiB ?? "n/a"} MiB at +${peak?.atMs ?? "n/a"} ms (A ${mib(peak?.aRssBytes)} + B ${mib(peak?.bRssBytes)} MiB current WS in one sample; probe ${report.memory.probe ?? "n/a"})`);
	console.log(`reference:  per-process lifetime peaks (not summed): A ${mib(perA?.lifetimePeakWorkingSetBytes)} MiB, B ${mib(perB?.lifetimePeakWorkingSetBytes)} MiB`);
	console.log(`elapsed:    ${report.elapsedMs} ms`);
	console.log(`verification: ${report.verified ? "PASS" : "FAILED"} (${report.verification.totalCount - report.verification.failedCount}/${report.verification.totalCount} checks)`);
	if (!report.verified) {
		for (const check of report.failures) console.error(`  - ${check.name}: ${JSON.stringify(check.detail)}`);
	}
}

try {
	await main();
} catch (error) {
	console.error(`[concurrent] fatal: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
	killOwned();
	cleanupTemp();
	process.exit(1);
}
