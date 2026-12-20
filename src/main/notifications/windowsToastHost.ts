/**
 * Windows 系统通知的进程外出口。
 *
 * Electron 的 `Notification.show()` 必须在 UI 线程调用 WinRT `IToastNotifier::Show`
 * （electron/electron#49106：XML 构造已挪到后台，Show 本身没有 Windows 侧修复）。
 * 那一次 COM 调用会堵住主进程，窗口输入和绘制一起停。
 *
 * 这里把同一份 toast XML 交给常驻的 PowerShell STA 进程去 Show。子进程用同一份
 * AppUserModelID，通知仍归属 PiDeck。点击经宿主的 Activated 回调送回。
 *
 * 只用于 stable 打包通道：dev 通道（未打包 / dev 安装包）与未打包 Electron 共用 AUMID，
 * 开始菜单里可能残留目标为裸 electron.exe 的 Electron.lnk；foreground toast 点击被它接走
 * 就会弹出 Electron 欢迎页，所以 dev 通道退回 Electron `show()` 的 protocol 深链激活。
 * 宿主起不来或单条失败时，调用方退回 Electron `show()`，通知不能静默丢失。
 *
 * node 单测没有 `process.versions.electron`，不会启动宿主，假 Notification 契约不变。
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const READY_TIMEOUT_MS = 8_000;
const SHOW_TIMEOUT_MS = 8_000;
const MAX_PENDING = 32;

export type HostEvent = { type: "ready" } | { type: "shown"; id: string } | { type: "failed"; id: string; message: string } | { type: "activated"; id: string; revealed: boolean } | { type: "ignore" };

/** 宿主 stdout 的一行。陌生行（例如漏收的 WinRT token）忽略，不能把协议打乱。 */
export function parseHostEvent(line: string): HostEvent {
	const trimmed = line.trim();
	if (trimmed === "ready") return { type: "ready" };
	const parts = trimmed.split("\t");
	if (parts[0] === "shown" && parts[1]) return { type: "shown", id: parts[1] };
	if (parts[0] === "failed" && parts[1]) return { type: "failed", id: parts[1], message: parts.slice(2).join("\t") };
	if (parts[0] === "activated" && parts[1]) return { type: "activated", id: parts[1], revealed: parts[2] === "ok" };
	return { type: "ignore" };
}

/**
 * 宿主弹出的 toast 不走 protocol。
 * `activationType="protocol"` 会让 Windows 再拉起一个进程做深链握手，点击进窗口要卡一拍。
 * 点击改由宿主的 Activated 回调把已有窗口前置。Electron 退回仍用原文，保留深链。
 */
export function toastXmlForHost(xml: string): string {
	return xml.replace(/<toast\b[^>]*>/, '<toast activationType="foreground">');
}

/** 一行一个请求。XML 走 base64，避免换行和引号打断协议。hwnd 是十进制窗口句柄，点击时由宿主前置。 */
export function encodeShowRequest(id: string, xml: string, hwnd?: string): string {
	const payload: { id: string; xml: string; hwnd?: string } = { id, xml: Buffer.from(xml, "utf8").toString("base64") };
	if (hwnd) payload.hwnd = hwnd;
	return JSON.stringify(payload);
}

/** Electron `getNativeWindowHandle()` → 宿主能用的十进制句柄。空句柄不传。 */
export function nativeWindowHandleToken(handle: Buffer | null | undefined): string | undefined {
	if (!handle || handle.length < 4) return undefined;
	const value = handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
	return value === 0n ? undefined : value.toString();
}

export function shouldUseWindowsToastHost(env: { platform: string; electron?: string; isDevBuild?: boolean } = { platform: process.platform, electron: process.versions.electron, isDevBuild: devBuild }): boolean {
	return env.platform === "win32" && Boolean(env.electron) && env.isDevBuild === false;
}

type PendingToast = {
	id: string;
	xml: string;
	onClick: () => void;
	onFailed?: (error: string) => void;
	fallbackShow: () => void;
	written: boolean;
	shown: boolean;
	fallbackUsed: boolean;
	timer?: ReturnType<typeof setTimeout>;
};

let configuredAumid: string | null = null;
let targetHwnd: (() => Buffer | null) | null = null;
/** 未登记前按 dev 通道处理后端：宁可不走宿主，也不能点通知弹出 Electron 欢迎页。 */
let devBuild = true;
let hostRevealedAt = 0;
let child: ChildProcessWithoutNullStreams | null = null;
let ready = false;
let broken = false;
let stopping = false;
let exitHooked = false;
let stdoutBuf = "";
let nextId = 1;
let readyTimer: ReturnType<typeof setTimeout> | null = null;
const pending = new Map<string, PendingToast>();

/** 与 `app.setAppUserModelId` 同一份字符串。未登记时退回 Electron，避免通知归属错位。isDevBuild 为 true（含 dev 安装包）时只走 Electron 深链。 */
export function configureWindowsToastHost(aumid: string, hwnd?: () => Buffer | null, isDevBuild = true): void {
	configuredAumid = aumid;
	targetHwnd = hwnd ?? null;
	devBuild = isDevBuild;
}

/** 宿主刚把窗口前置过。`revealMainWindow` 消费后不再走置顶抢前台，避免把还原动画掐掉。 */
export function consumeToastHostReveal(): boolean {
	if (hostRevealedAt === 0 || Date.now() - hostRevealedAt > 1_000) return false;
	hostRevealedAt = 0;
	return true;
}

export function stopWindowsToastHost(): void {
	stopping = true;
	killHost();
}

/**
 * Windows + Electron 时把 toast 交给宿主。返回前不会调用 fallback。
 * 其它平台、未登记 AUMID、宿主已坏：立刻 fallback。
 */
export function deliverSystemToast(input: { xml: string; onClick: () => void; fallbackShow: () => void; onFailed?: (error: string) => void }): void {
	if (!shouldUseWindowsToastHost() || !configuredAumid || broken) {
		input.fallbackShow();
		return;
	}
	evictIfNeeded();
	const toast: PendingToast = {
		id: String(nextId++),
		xml: input.xml,
		onClick: input.onClick,
		onFailed: input.onFailed,
		fallbackShow: input.fallbackShow,
		written: false,
		shown: false,
		fallbackUsed: false,
	};
	pending.set(toast.id, toast);
	try {
		ensureHost(configuredAumid);
		if (ready) writeShow(toast);
	} catch (error) {
		failToast(toast, error);
	}
}

function evictIfNeeded(): void {
	while (pending.size >= MAX_PENDING) {
		const oldest = pending.keys().next().value;
		if (oldest === undefined) return;
		const toast = pending.get(oldest);
		pending.delete(oldest);
		if (toast?.timer) clearTimeout(toast.timer);
	}
}

function ensureHost(aumid: string): void {
	if (child) return;
	hookExit();
	const scriptPath = join(tmpdir(), "pideck-windows-toast-host.ps1");
	writeFileSync(scriptPath, windowsToastHostScript(), "utf8");
	const exe = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	child = spawn(exe, ["-NoProfile", "-NonInteractive", "-STA", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-Aumid", aumid], {
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	});
	child.stdout.setEncoding("utf8");
	child.stderr.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => onStdout(chunk));
	child.stderr.on("data", () => {
		// 协议只走 stdout。stderr 留给系统噪声，不参与判定。
	});
	child.on("error", (error) => {
		if (!stopping) markBroken(error);
	});
	child.on("exit", () => {
		child = null;
		ready = false;
		if (!stopping) markBroken(new Error("toast host exited"));
	});
	readyTimer = setTimeout(() => {
		if (!ready && !stopping) markBroken(new Error("toast host did not become ready"));
	}, READY_TIMEOUT_MS);
}

function hookExit(): void {
	if (exitHooked) return;
	exitHooked = true;
	process.on("exit", () => {
		child?.kill();
	});
}

function killHost(): void {
	if (readyTimer) {
		clearTimeout(readyTimer);
		readyTimer = null;
	}
	const current = child;
	child = null;
	ready = false;
	current?.kill();
}

function onStdout(chunk: string): void {
	stdoutBuf += chunk;
	let newline = stdoutBuf.indexOf("\n");
	while (newline !== -1) {
		const line = stdoutBuf.slice(0, newline);
		stdoutBuf = stdoutBuf.slice(newline + 1);
		handleEvent(parseHostEvent(line));
		newline = stdoutBuf.indexOf("\n");
	}
}

function handleEvent(event: HostEvent): void {
	if (event.type === "ready") {
		ready = true;
		if (readyTimer) {
			clearTimeout(readyTimer);
			readyTimer = null;
		}
		for (const toast of pending.values()) {
			if (!toast.written && !toast.fallbackUsed) writeShow(toast);
		}
		return;
	}
	if (event.type === "ignore") return;
	const toast = pending.get(event.id);
	if (!toast) return;
	if (event.type === "shown") {
		toast.shown = true;
		if (toast.timer) clearTimeout(toast.timer);
		return;
	}
	if (event.type === "failed") {
		failToast(toast, event.message || "toast host failed");
		return;
	}
	if (event.revealed) hostRevealedAt = Date.now();
	try {
		toast.onClick();
	} catch {
		hostRevealedAt = 0;
	}
	pending.delete(toast.id);
}

function writeShow(toast: PendingToast): void {
	if (!child?.stdin || toast.written || toast.fallbackUsed) return;
	toast.written = true;
	toast.timer = setTimeout(() => {
		if (!toast.shown && !toast.fallbackUsed) failToast(toast, "toast host timed out");
	}, SHOW_TIMEOUT_MS);
	const hwnd = nativeWindowHandleToken(targetHwnd?.() ?? null);
	const line = `${encodeShowRequest(toast.id, toastXmlForHost(toast.xml), hwnd)}\n`;
	child.stdin.write(line, (error) => {
		if (error) failToast(toast, error);
	});
}

function failToast(toast: PendingToast, error: unknown): void {
	if (toast.timer) clearTimeout(toast.timer);
	const message = error instanceof Error ? error.message : String(error);
	try {
		toast.onFailed?.(message);
	} catch {
		// 日志失败不影响退回
	}
	if (!toast.shown && !toast.fallbackUsed) {
		toast.fallbackUsed = true;
		try {
			toast.fallbackShow();
		} catch {
			// 退回失败也不得抛进主流程
		}
	}
	if (!toast.shown) pending.delete(toast.id);
}

function markBroken(error: unknown): void {
	broken = true;
	killHost();
	for (const toast of [...pending.values()]) failToast(toast, error);
}

/** 宿主脚本。协议只走 [Console]::Out，add_Activated 的返回值必须丢掉。 */
export function windowsToastHostScript(): string {
	return [
		"param([Parameter(Mandatory = $true)][string]$Aumid)",
		"$ErrorActionPreference = 'Stop'",
		"$ProgressPreference = 'SilentlyContinue'",
		"$InformationPreference = 'SilentlyContinue'",
		"$WarningPreference = 'SilentlyContinue'",
		"try {",
		"  Add-Type -TypeDefinition @'",
		"using System;",
		"using System.Runtime.InteropServices;",
		"public static class PiDeckToastAppModel {",
		'  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]',
		"  public static extern int SetCurrentProcessExplicitAppUserModelID(string appID);",
		"}",
		"'@",
		"  $hr = [PiDeckToastAppModel]::SetCurrentProcessExplicitAppUserModelID($Aumid)",
		'  if ($hr -ne 0) { throw "set-aumid=$hr" }',
		"  Add-Type -TypeDefinition @'",
		"using System;",
		"using System.Runtime.InteropServices;",
		"public static class PiDeckToastForeground {",
		'  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);',
		'  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
		'  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
		'  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
		'  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);',
		"  public static bool Reveal(IntPtr hwnd) {",
		"    if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) return false;",
		"    if (IsIconic(hwnd)) ShowWindow(hwnd, 9);",
		"    else if (!IsWindowVisible(hwnd)) ShowWindow(hwnd, 5);",
		"    SwitchToThisWindow(hwnd, true);",
		"    return true;",
		"  }",
		"}",
		"'@",
		"  $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]",
		"  $null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]",
		"  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($Aumid)",
		"  Add-Type -AssemblyName System.Windows.Forms",
		"  $queue = [System.Collections.Queue]::Synchronized((New-Object System.Collections.Queue))",
		"  $rs = [runspacefactory]::CreateRunspace()",
		"  $rs.Open()",
		"  $ps = [powershell]::Create()",
		"  $ps.Runspace = $rs",
		"  $null = $ps.AddScript({",
		"    param($q)",
		"    try {",
		"      while ($null -ne ($line = [Console]::In.ReadLine())) { $q.Enqueue($line) }",
		"    } catch {}",
		"    $q.Enqueue('__exit__')",
		"  }).AddArgument($queue)",
		"  $null = $ps.BeginInvoke()",
		"  function Emit([string]$line) {",
		"    [Console]::Out.WriteLine($line)",
		"    [Console]::Out.Flush()",
		"  }",
		"  $live = New-Object System.Collections.Generic.List[object]",
		"  Emit 'ready'",
		"  while ($true) {",
		"    $batch = @()",
		"    $sync = $queue.SyncRoot",
		"    [System.Threading.Monitor]::Enter($sync)",
		"    try {",
		"      while ($queue.Count -gt 0) { $batch += $queue.Dequeue() }",
		"    } finally {",
		"      [System.Threading.Monitor]::Exit($sync)",
		"    }",
		"    foreach ($line in $batch) {",
		"      if ($line -eq '__exit__') { return }",
		"      $id = ''",
		"      try {",
		"        $req = $line | ConvertFrom-Json",
		"        $id = [string]$req.id",
		"        $xmlText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$req.xml))",
		"        $xml = New-Object Windows.Data.Xml.Dom.XmlDocument",
		"        $xml.LoadXml($xmlText)",
		"        $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
		"        $hwnd = [IntPtr]::Zero",
		"        if ($req.hwnd) { $hwnd = New-Object IntPtr ([int64]$req.hwnd) }",
		"        $idCopy = $id",
		"        $hwndCopy = $hwnd",
		"        $onActivated = {",
		"          param($sender, $args)",
		"          $flag = 'miss'",
		"          try { if ([PiDeckToastForeground]::Reveal($hwndCopy)) { $flag = 'ok' } } catch {}",
		'          [Console]::Out.WriteLine("activated`t$idCopy`t$flag")',
		"          [Console]::Out.Flush()",
		"        }.GetNewClosure()",
		"        $null = $toast.add_Activated($onActivated)",
		"        $notifier.Show($toast)",
		"        $live.Add($toast)",
		"        $live.Add($onActivated)",
		"        if ($live.Count -gt 64) { $live.RemoveAt(0); $live.RemoveAt(0) }",
		'        Emit ("shown`t" + $id)',
		"      } catch {",
		"        $msg = ($_.Exception.Message -replace '[^\\x20-\\x7E]', '?')",
		'        Emit ("failed`t" + $id + "`t" + $msg)',
		"      }",
		"    }",
		"    [System.Windows.Forms.Application]::DoEvents()",
		"    Start-Sleep -Milliseconds 40",
		"  }",
		"} catch {",
		"  [Console]::Error.WriteLine(($_.Exception.Message -replace '[\\r\\n]', ' '))",
		"  exit 1",
		"}",
		"",
	].join("\r\n");
}
