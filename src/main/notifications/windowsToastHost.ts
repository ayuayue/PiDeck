/**
 * Windows 上 Electron 的 Notification.show() 在 UI 线程等待 WinRT Show，推迟一拍也会卡住输入。
 * 所有通道都把 Show 交给同一常驻进程；能否直接激活只决定点击路由，不决定在哪个线程弹通知。
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join } from "node:path";

const READY_TIMEOUT_MS = 8_000;
const SHOW_TIMEOUT_MS = 8_000;
const MAX_PENDING = 32;

export type HostEvent = { type: "ready" } | { type: "shown" | "activated"; id: string } | { type: "failed"; id: string; message: string } | { type: "ignore" };

/** stdout 每行一个事件。忽略 WinRT token 等非协议输出。 */
export function parseHostEvent(line: string): HostEvent {
	const trimmed = line.trim();
	if (trimmed === "ready") return { type: "ready" };
	const [type, id, ...detail] = trimmed.split("\t");
	if (id && (type === "shown" || type === "activated")) return { type, id };
	if (id && type === "failed") return { type, id, message: detail.join("\t") };
	return { type: "ignore" };
}

/** 直接激活时不让 Shell 另起进程。快捷方式归属不明时原样保留协议及会话目标。 */
export function toastXmlForHost(xml: string, direct: boolean): string {
	return direct ? xml.replace(/<toast\b[^>]*>/, '<toast activationType="foreground">') : xml;
}

/** 一行一个请求。XML 走 base64，避免换行和引号打断协议。 */
export function encodeShowRequest(id: string, xml: string, direct = false): string {
	return JSON.stringify({ id, xml: Buffer.from(toastXmlForHost(xml, direct), "utf8").toString("base64"), direct });
}

/** Node 单测和其它平台继续使用 Electron 出口。 */
export function shouldUseWindowsToastHost(env: { platform: string; electron?: string } = { platform: process.platform, electron: process.versions.electron }): boolean {
	return env.platform === "win32" && Boolean(env.electron);
}

type ToastRequest = {
	xml: string;
	onClick: () => void;
	onFailed?: (error: string) => void;
	fallbackShow: () => void;
};

type PendingToast = ToastRequest & {
	id: string;
	direct: boolean;
	timer?: ReturnType<typeof setTimeout>;
};

let configuredAumid: string | null = null;
let canActivateDirectly = () => false;
let child: ChildProcessWithoutNullStreams | null = null;
let ready = false;
let stopping = false;
let exitHooked = false;
let stdoutBuf = "";
let nextId = 1;
let readyTimer: ReturnType<typeof setTimeout> | undefined;
const pending = new Map<string, PendingToast>();
// 已展示的通知只需保留点击回调，宿主异常退出时不能再弹一遍。
const clicks = new Map<string, () => void>();

/** 与 app.setAppUserModelId 同源；快捷方式扫描在启动稍后才完成，发送时再读缓存。 */
export function configureWindowsToastHost(aumid: string, direct: () => boolean): void {
	configuredAumid = aumid;
	canActivateDirectly = direct;
}

/** 退出时取消请求，不在正在关闭的窗口上触发备用通知。 */
export function stopWindowsToastHost(): void {
	stopping = true;
	killHost();
	for (const toast of pending.values()) clearTimeout(toast.timer);
	pending.clear();
}

/** 仅在宿主已就绪且无未决请求时返回 PID，供 Windows 空闲工作集回收调用（常驻不断开通知中心点击）。 */
export function getWindowsToastHostIdlePid(): number | undefined {
	if (!child || !ready || pending.size > 0) return undefined;
	return typeof child.pid === "number" && Number.isInteger(child.pid) && child.pid > 0 ? child.pid : undefined;
}

/** 同步入口不等待 PowerShell 启动或 WinRT 显示。 */
export function deliverSystemToast(input: ToastRequest): void {
	if (stopping) return;
	if (!shouldUseWindowsToastHost() || !configuredAumid) {
		input.fallbackShow();
		return;
	}
	if (pending.size >= MAX_PENDING) {
		input.onFailed?.("toast queue full");
		return;
	}
	const toast: PendingToast = { ...input, id: String(nextId++), direct: canActivateDirectly() };
	pending.set(toast.id, toast);
	try {
		ensureHost(configuredAumid);
		if (ready) writeShow(toast);
	} catch (error) {
		failToast(toast, error);
	}
}

/** 固定脚本随参数传入，不在首次通知时同步写盘，也不会与另一实例争用临时脚本。 */
function ensureHost(aumid: string): void {
	if (child) return;
	if (!exitHooked) {
		exitHooked = true;
		process.on("exit", () => child?.kill());
	}
	const { SystemRoot = "C:\\Windows", TEMP, TMP, USERPROFILE, LOCALAPPDATA, APPDATA, ProgramData } = process.env;
	const exe = join(SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	const script = Buffer.from(windowsToastHostScript(), "utf16le").toString("base64");
	const host = spawn(exe, ["-NoProfile", "-NonInteractive", "-MTA", "-EncodedCommand", script], {
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
		env: { SystemRoot, TEMP, TMP, USERPROFILE, LOCALAPPDATA, APPDATA, ProgramData, PIDECK_TOAST_AUMID: aumid, PIDECK_TOAST_PARENT: String(process.pid) },
	});
	child = host;
	host.stdout.setEncoding("utf8");
	host.stdout.on("data", (chunk: string) => {
		if (child === host) onStdout(chunk);
	});
	host.stderr.resume();
	// 旧进程的 exit/error 可能迟于下次启动，不能误杀新进程或让单次故障永久退回 UI 线程。
	const failed = (error: Error) => {
		if (child !== host) return;
		killHost();
		for (const toast of [...pending.values()]) failToast(toast, error, !toast.timer);
	};
	host.stdin.on("error", failed);
	host.on("error", failed);
	host.on("exit", () => failed(new Error("toast host exited")));
	readyTimer = setTimeout(() => failed(new Error("toast host did not become ready")), READY_TIMEOUT_MS);
}

function killHost(): void {
	clearTimeout(readyTimer);
	const current = child;
	child = null;
	ready = false;
	stdoutBuf = "";
	clicks.clear();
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
		if (ready) return;
		ready = true;
		clearTimeout(readyTimer);
		for (const toast of pending.values()) writeShow(toast);
		return;
	}
	if (event.type === "ignore") return;
	const toast = pending.get(event.id);
	if (event.type === "failed") {
		// 仅直接激活失败时，仍在宿主里用原始协议重试，不在主线程等 WinRT。
		if (toast?.direct) {
			clearTimeout(toast.timer);
			toast.direct = false;
			writeShow(toast);
		} else if (toast) failToast(toast, event.message || "toast host failed", false);
		return;
	}
	// Activated 可先于 Show 返回。先结算定时器，再派发目标；重复事件一律无效。
	if (toast) {
		clearTimeout(toast.timer);
		pending.delete(event.id);
	}
	if (event.type === "shown") {
		if (toast?.direct) {
			const oldest = clicks.keys().next().value;
			if (oldest && clicks.size >= MAX_PENDING) clicks.delete(oldest);
			clicks.set(event.id, toast.onClick);
		}
		return;
	}
	const click = toast?.direct ? toast.onClick : clicks.get(event.id);
	clicks.delete(event.id);
	try {
		click?.();
	} catch {
		// 窗口销毁不能中断后续通知。
	}
}

function writeShow(toast: PendingToast): void {
	if (!child) return;
	toast.timer = setTimeout(() => {
		// Show 卡死时后面的请求也无法处理。此时不知道系统是否已接收，不能在 UI 线程重弹。
		killHost();
		for (const request of [...pending.values()]) failToast(request, "toast host timed out", false);
	}, SHOW_TIMEOUT_MS);
	child.stdin.write(`${encodeShowRequest(toast.id, toast.xml, toast.direct)}\n`, (error) => {
		if (error) failToast(toast, error);
	});
}

function failToast(toast: PendingToast, error: unknown, allowFallback = true): void {
	if (!pending.delete(toast.id)) return;
	clearTimeout(toast.timer);
	try {
		toast.onFailed?.(error instanceof Error ? error.message : String(error));
	} catch {
		// 日志失败不影响退回。
	}
	if (!allowFallback) return;
	try {
		toast.fallbackShow();
	} catch {
		// 最后的原生兜底也不能影响会话。
	}
}

/**
 * MTA 下 WinRT 可以直接在回调线程调用托管委托，无须 PowerShell runspace 或 40ms 的消息泵轮询。
 * 只把前台权限让给父进程，不跨进程同步 ShowWindow 等动画；父进程先派发目标，再统一还原当前窗口。
 */
export function windowsToastHostScript(): string {
	return String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public sealed class PiDeckToast {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  public static extern int SetCurrentProcessExplicitAppUserModelID(string appID);
  [DllImport("user32.dll")]
  private static extern bool AllowSetForegroundWindow(uint pid);
  private readonly string id;
  private readonly uint parent;
  public PiDeckToast(string id, uint parent) { this.id = id; this.parent = parent; }
  public void Activated(object sender, object args) {
    try {
      AllowSetForegroundWindow(parent);
      Console.WriteLine("activated\t" + id);
      Console.Out.Flush();
    } catch (System.IO.IOException) { }
  }
}
'@
$aumid = $env:PIDECK_TOAST_AUMID
if ([PiDeckToast]::SetCurrentProcessExplicitAppUserModelID($aumid) -ne 0) { throw 'set-aumid' }
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid)
$live = New-Object System.Collections.Queue
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $id = ''
  try {
    $req = $line | ConvertFrom-Json
    $id = [string]$req.id
    $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
    $xml.LoadXml([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($req.xml)))
    $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
    if ($req.direct) {
      $target = [PiDeckToast]::new($id, [uint32]$env:PIDECK_TOAST_PARENT)
      $handler = [PiDeckToast].GetMethod('Activated').CreateDelegate($toast.GetType().GetEvent('Activated').EventHandlerType, $target)
      $null = $toast.add_Activated($handler)
    }
    $notifier.Show($toast)
    if ($req.direct) {
      $live.Enqueue(@($toast, $handler))
      if ($live.Count -gt ${MAX_PENDING}) { $null = $live.Dequeue() }
    }
    [Console]::Out.WriteLine('shown' + [char]9 + $id)
  } catch {
    $msg = ($_.Exception.Message -replace '[^\x20-\x7E]', '?')
    [Console]::Out.WriteLine('failed' + [char]9 + $id + [char]9 + $msg)
  }
}`;
}
