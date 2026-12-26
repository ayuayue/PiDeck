/**
 * pack:dev 打包前防冲突检查。
 *
 * 背景：退出 PiDeck Dev 后若仍有残留进程（ACP CLI 的 node 孙进程、ELECTRON_RUN_AS_NODE
 * 起的 agent-memory MCP 等），它们会锁住 release-dev/win-unpacked 下的 exe/资源，导致
 * electron-builder 覆盖/重命名失败并留下半成品 win-unpacked.tmp。这里在打包前：
 * 1. 扫描仍指向 release-dev/win-unpacked 的进程：可执行路径或命令行命中输出目录，
 *    以及 PiDeck 自己拉起的 ACP/pi 残留标记（codebuddy-code --acp、
 *    pi-coding-agent cli.js --mode rpc、pideck-agent-memory/server.mjs）；
 * 2. 有残留就在当前终端询问是否立即结束：按 y 结束并继续，按 n 放弃，30 秒内未选择
 *    自动结束并继续；确认后逐个 taskkill /T 杀掉进程树并轮询确认占用已释放，再放行打包；
 * 3. 非交互环境（无控制台）不自动杀，仅列出 PID 与正确的 taskkill 命令后中止；
 * 4. 清掉 electron-builder 上次失败遗留的 win-unpacked.tmp。
 *
 * 交互输入说明：`npm run` 默认把子进程 stdin 接成管道并立即 close（readline 直接 EOF），
 * 因此 Windows 下改用 `\\.\CONIN$` 直接打开控制台输入并切 raw 模式单键读取；直接
 * `node scripts/pack-dev.js` 时 stdin 本身就是 TTY，走 stdin。
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const tty = require("node:tty");

/** 无确认时自动清理的等待时长。 */
const DEFAULT_CONFIRM_TIMEOUT_MS = 30_000;
/** 杀进程后等待占用释放的轮询参数。 */
const RELEASE_TIMEOUT_MS = 10_000;
const RELEASE_POLL_MS = 500;

/** 仅靠命令行识别的 PiDeck 自己拉起的残留进程（cwd 在输出目录，但 exe/命令行不含该路径）。 */
function isPiDeckSpawnedResidue(commandLine) {
	if (!commandLine) return false;
	if (/codebuddy-code/i.test(commandLine) && /--acp(?:\s|$)/i.test(commandLine)) return true;
	if (/pi-coding-agent[\\/]dist[\\/]bundle[\\/]cli\.js/i.test(commandLine) && /--mode\s+rpc/i.test(commandLine)) return true;
	return false;
}

function findDevOutputBlockers(processes, needles) {
	const lowerNeedles = needles.filter(Boolean).map((needle) => needle.toLowerCase());
	return processes.filter((entry) => {
		const exe = String(entry.exe || "").toLowerCase();
		const cmd = String(entry.cmd || "");
		const lowerCmd = cmd.toLowerCase();
		if (lowerNeedles.some((needle) => exe.startsWith(needle) || lowerCmd.includes(needle))) return true;
		return isPiDeckSpawnedResidue(cmd);
	});
}

function quotePowerShell(value) {
	return `'${String(value).replace(/'/g, "''")}'`;
}

function buildBlockerPowerShell(needles) {
	const list = `@(${needles.map(quotePowerShell).join(",")})`;
	return [
		"$ErrorActionPreference='SilentlyContinue'",
		`$needles=${list}`,
		"$rows=@(Get-CimInstance Win32_Process | Where-Object {",
		"  if ($_.ProcessId -eq $PID) { return $false }",
		"  $hit=$false",
		"  foreach ($needle in $needles) {",
		"    if ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($needle,[StringComparison]::OrdinalIgnoreCase)) { $hit=$true; break }",
		"    if ($_.CommandLine -and $_.CommandLine.IndexOf($needle,[StringComparison]::OrdinalIgnoreCase) -ge 0) { $hit=$true; break }",
		"  }",
		"  if (-not $hit -and $_.CommandLine -match 'codebuddy-code' -and $_.CommandLine -match '--acp(\\s|$)') { $hit=$true }",
		"  if (-not $hit -and $_.CommandLine -match 'pi-coding-agent[\\\\/]dist[\\\\/]bundle[\\\\/]cli\\.js' -and $_.CommandLine -match '--mode\\s+rpc') { $hit=$true }",
		"  $hit",
		"} | ForEach-Object { [pscustomobject]@{ pid=[int]$_.ProcessId; name=[string]$_.Name; exe=[string]$_.ExecutablePath; cmd=[string]$_.CommandLine } })",
		"if ($rows.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $rows -Compress }",
	].join("; ");
}

function listWindowsProcesses(needles) {
	const raw = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", buildBlockerPowerShell(needles)], {
		encoding: "utf8",
		windowsHide: true,
		maxBuffer: 8 * 1024 * 1024,
	});
	const text = String(raw || "").trim();
	if (!text) return [];
	const parsed = JSON.parse(text);
	return Array.isArray(parsed) ? parsed : [parsed];
}

/** 多 PID 只允许出现一次 /T（重复 /T 会报「'/T' 选项不允许超过 '1' 次」）。 */
function buildTaskkillCommand(pids) {
	return `taskkill /F /T ${pids.map((pid) => `/PID ${pid}`).join(" ")}`;
}

function killWindowsProcessTree(pid) {
	try {
		execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
		return true;
	} catch {
		// 进程可能已自行退出（taskkill 返回 128），统一按「不再占用」处理，由后续重扫兜底。
		return false;
	}
}

function formatBlockerLines(blockers) {
	return blockers.map(
		(entry) =>
			`  PID ${entry.pid}  ${entry.name || ""}  ${String(entry.cmd || entry.exe || "")
				.trim()
				.slice(0, 220)}`,
	);
}

function buildAbortMessage(root, blockers) {
	const pids = blockers.map((entry) => entry.pid);
	return [`发现 ${blockers.length} 个进程仍占用 ${path.relative(root, path.join("release-dev", "win-unpacked"))}，打包会冲突：`, ...formatBlockerLines(blockers), "", "请先完全退出 PiDeck Dev；确认无用后可执行：", `  ${buildTaskkillCommand(pids)}`, "清理后重新执行 npm run pack:dev。"].join("\n");
}

/** 验证控制台句柄真的能切 raw 模式：无人终端/CI 下 CONIN$ 可能能打开但 setRawMode 报 EPERM，不能当交互终端用。 */
function canUseRawMode(stream) {
	if (typeof stream.setRawMode !== "function") return false;
	try {
		stream.setRawMode(true);
		stream.setRawMode(false);
		return true;
	} catch {
		return false;
	}
}

/** 打开可交互的控制台输入。npm run 下 stdin 是已关闭的管道，Windows 需直接开 CONIN$。 */
function openConsoleStream() {
	if (process.stdin.isTTY && canUseRawMode(process.stdin)) return { stream: process.stdin, owned: false };
	if (process.platform !== "win32") return null;
	let fd;
	try {
		fd = fs.openSync("\\\\.\\CONIN$", "r");
	} catch {
		return null;
	}
	let stream;
	try {
		stream = new tty.ReadStream(fd);
	} catch {
		try {
			fs.closeSync(fd);
		} catch {}
		return null;
	}
	if (!canUseRawMode(stream)) {
		try {
			stream.destroy();
		} catch {}
		return null;
	}
	return { stream, owned: true };
}

/**
 * 询问用户是否结束占用进程：
 * - 按 y（不区分大小写）→ "yes"；按 n / 回车 / Ctrl+C → "abort"；
 * - timeoutMs 内无操作 → "timeout"（由调用方按「自动结束并继续」处理）；
 * - 没有可用的控制台 → null（非交互，按中止处理，不自动杀）。
 */
function promptKillDecision(blockers, { timeoutMs = DEFAULT_CONFIRM_TIMEOUT_MS, output = process.stdout, input, openInput = openConsoleStream } = {}) {
	const opened = input ? { stream: input, owned: false } : openInput();
	if (!opened) return Promise.resolve(null);
	const { stream, owned } = opened;
	const seconds = Math.max(1, Math.round(timeoutMs / 1000));
	const promptText = `[preflight] 是否立即结束上述 ${blockers.length} 个进程并继续打包？按 y 结束并继续，按 n 放弃`;
	const draw = (left) => {
		if (typeof output.write === "function") output.write(`\r\x1b[2K${promptText}（${left} 秒内未选择将自动结束并继续）`);
	};
	return new Promise((resolve) => {
		let settled = false;
		let left = seconds;
		const finish = (decision) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			clearInterval(countdown);
			stream.removeListener("data", onData);
			try {
				stream.setRawMode?.(false);
				stream.pause?.();
			} catch {}
			if (owned) {
				try {
					stream.destroy();
				} catch {}
			}
			if (typeof output.write === "function") output.write("\n");
			resolve(decision);
		};
		const onData = (chunk) => {
			for (const ch of String(chunk)) {
				if (ch === "y" || ch === "Y") return finish("yes");
				if (ch === "n" || ch === "N" || ch === "\r" || ch === "\n" || ch === "\x03") return finish("abort");
			}
		};
		const timer = setTimeout(() => finish("timeout"), timeoutMs);
		const countdown = setInterval(() => {
			left = Math.max(0, left - 1);
			draw(left);
		}, 1000);
		draw(left);
		try {
			stream.setRawMode?.(true);
			stream.resume?.();
		} catch {}
		stream.on("data", onData);
	});
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

const defaultSleep = sleep;

async function assertReleaseDevIdle({
	root,
	outputDir = "release-dev",
	platform = process.platform,
	listProcesses = listWindowsProcesses,
	killProcess = killWindowsProcessTree,
	promptKill = promptKillDecision,
	timeoutMs = DEFAULT_CONFIRM_TIMEOUT_MS,
	releaseTimeoutMs = RELEASE_TIMEOUT_MS,
	releasePollMs = RELEASE_POLL_MS,
	sleepFn = defaultSleep,
	log = console.log,
	warn = console.warn,
} = {}) {
	const devDir = path.join(root, outputDir);
	const winUnpacked = path.join(devDir, "win-unpacked");
	const tmpDir = path.join(devDir, "win-unpacked.tmp");

	if (fs.existsSync(tmpDir)) {
		warn(`[preflight] 清理上次打包失败遗留的半成品目录：${path.relative(root, tmpDir)}`);
		try {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		} catch (error) {
			throw new Error(`无法清理 ${tmpDir}（可能仍被进程占用）：${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (platform !== "win32") return;

	const needles = [winUnpacked, "release-dev\\win-unpacked", "release-dev/win-unpacked"];
	const scan = () => findDevOutputBlockers(listProcesses(needles), needles);
	const blockers = scan();
	if (blockers.length === 0) return;

	const relativeOut = path.relative(root, winUnpacked);
	log([`[preflight] 发现 ${blockers.length} 个进程仍占用 ${relativeOut}，打包会冲突：`, ...formatBlockerLines(blockers)].join("\n"));

	const decision = await promptKill(blockers, { timeoutMs });
	if (decision !== "yes" && decision !== "timeout") {
		const error = new Error(buildAbortMessage(root, blockers));
		error.blockers = blockers;
		throw error;
	}
	if (decision === "timeout") {
		log(`[preflight] ${Math.round(timeoutMs / 1000)} 秒内未确认，自动结束上述进程并继续打包…`);
	} else {
		log("[preflight] 已确认，正在结束占用进程…");
	}

	for (const entry of blockers) killProcess(entry.pid);

	let remaining = scan();
	const deadline = Date.now() + releaseTimeoutMs;
	while (remaining.length > 0 && Date.now() < deadline) {
		await sleepFn(releasePollMs);
		remaining = scan();
	}
	if (remaining.length === 0) {
		log(`[preflight] 占用已释放（清理 ${blockers.length} 个进程），继续打包。`);
		return;
	}
	const stillBlocking = new Set(remaining.map((entry) => entry.pid));
	const error = new Error([`已尝试结束占用进程，但仍有 ${remaining.length} 个进程占用 ${relativeOut}：`, ...formatBlockerLines(remaining), "", "请手动关闭后重试，或执行：", `  ${buildTaskkillCommand([...stillBlocking])}`, "若程序有托盘图标，请先从托盘完全退出 PiDeck Dev。"].join("\n"));
	error.blockers = remaining;
	throw error;
}

/** 给 pack-dev.js 使用的入口：失败时打印说明并退出，不抛栈。 */
async function guardDevOutputDir(root, options = {}) {
	try {
		await assertReleaseDevIdle({ root, log: (msg) => console.log(msg), warn: (msg) => console.warn(msg), ...options });
	} catch (error) {
		console.error(`\n❌ [preflight] ${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(1);
	}
}

module.exports = {
	DEFAULT_CONFIRM_TIMEOUT_MS,
	assertReleaseDevIdle,
	buildAbortMessage,
	buildBlockerPowerShell,
	buildTaskkillCommand,
	findDevOutputBlockers,
	formatBlockerLines,
	guardDevOutputDir,
	isPiDeckSpawnedResidue,
	killWindowsProcessTree,
	listWindowsProcesses,
	promptKillDecision,
};
