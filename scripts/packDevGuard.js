/**
 * pack:dev 打包前防冲突检查。
 *
 * 背景：退出 PiDeck Dev 后若仍有残留进程（ACP CLI 的 node 孙进程、ELECTRON_RUN_AS_NODE
 * 起的 agent-memory MCP 等），它们会锁住 release-dev/win-unpacked 下的 exe/资源，导致
 * electron-builder 覆盖/重命名失败并留下半成品 win-unpacked.tmp。这里在打包前：
 * 1. 扫描仍指向 release-dev/win-unpacked 的进程：可执行路径或命令行命中输出目录，
 *    以及 PiDeck 自己拉起的 ACP/pi 残留标记（codebuddy-code --acp、
 *    pi-coding-agent cli.js --mode rpc、pideck-agent-memory/server.mjs）；
 * 2. 有残留就列出 PID/名称/命令行并中止打包（不自动杀，避免误伤仍在使用的实例）；
 * 3. 清掉 electron-builder 上次失败遗留的 win-unpacked.tmp。
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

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

function assertReleaseDevIdle({ root, outputDir = "release-dev", platform = process.platform, listProcesses = listWindowsProcesses, log = console.log, warn = console.warn } = {}) {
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
	const blockers = findDevOutputBlockers(listProcesses(needles), needles);
	if (blockers.length === 0) return;
	const lines = blockers.map(
		(entry) =>
			`  PID ${entry.pid}  ${entry.name || ""}  ${String(entry.cmd || entry.exe || "")
				.trim()
				.slice(0, 220)}`,
	);
	const pids = blockers.map((entry) => entry.pid);
	const error = new Error([`发现 ${blockers.length} 个进程仍占用 ${path.relative(root, winUnpacked)}，打包会冲突：`, ...lines, "", "请先完全退出 PiDeck Dev；确认无用后可执行：", `  taskkill ${pids.map((pid) => `/PID ${pid} /T /F`).join(" ")}`, "清理后重新执行 npm run pack:dev。"].join("\n"));
	error.blockers = blockers;
	throw error;
}

/** 给 pack-dev.js 使用的入口：失败时打印说明并退出，不抛栈。 */
function guardDevOutputDir(root) {
	try {
		assertReleaseDevIdle({ root, log: (msg) => console.log(msg), warn: (msg) => console.warn(msg) });
	} catch (error) {
		console.error(`\n❌ [preflight] ${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(1);
	}
}

module.exports = { assertReleaseDevIdle, buildBlockerPowerShell, findDevOutputBlockers, guardDevOutputDir, isPiDeckSpawnedResidue, listWindowsProcesses };
