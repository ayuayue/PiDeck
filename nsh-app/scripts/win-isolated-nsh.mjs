#!/usr/bin/env node
/**
 * 在 Windows 上使用独立隐藏桌面（Win32 CreateDesktop + lpDesktop）运行 `nsh` 命令，
 * 避免 `nsh test --target windows --headless` 弹出宿主窗口或抢占用户当前输入焦点。
 * 非 Windows 平台直接透传执行 `nsh`。
 *
 * 用法（在 nsh-app/ 目录下）：
 *   node scripts/win-isolated-nsh.mjs test --offline --target windows --headless ui/ShellPreview.tsx < steps.js
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

if (args.length === 0) {
  process.stderr.write("用法: node scripts/win-isolated-nsh.mjs <nsh 参数...>\n");
  process.exit(2);
}

function buildPath() {
  const sep = process.platform === "win32" ? ";" : ":";
  const current = process.env.PATH || "";
  const extra = [];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    if (local) extra.push(join(local, "nsh", "bin"));
  } else {
    const home = process.env.HOME;
    if (home) extra.push(join(home, ".local", "bin"), join(home, ".nsh", "bin"));
  }
  const missing = extra.filter((dir) => dir && !current.split(sep).includes(dir));
  return missing.length ? `${missing.join(sep)}${sep}${current}` : current;
}

function resolveNshBinary() {
  if (process.env.NSH_BIN) return process.env.NSH_BIN;
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const candidate = join(process.env.LOCALAPPDATA, "nsh", "bin", "nsh.exe");
    if (existsSync(candidate)) return candidate;
  }
  return "nsh";
}

function readAllStdin() {
  if (process.stdin.isTTY) return "";
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function quoteWinArg(arg) {
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>^()]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)\"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

const env = { ...process.env, PATH: buildPath() };
const nshBin = resolveNshBinary();
const stdinText = readAllStdin();

if (process.platform !== "win32") {
  const res = spawnSync(nshBin, args, {
    cwd: process.cwd() || APP_DIR,
    env,
    input: stdinText,
    stdio: ["pipe", "inherit", "inherit"],
  });
  process.exit(res.status ?? 1);
}

const commandLine = [quoteWinArg(nshBin), ...args.map(quoteWinArg)].join(" ");
const workDir = process.cwd() || APP_DIR;
const timeoutMs = Number.parseInt(process.env.NSH_ISOLATED_TIMEOUT_MS || "180000", 10) || 180000;

const psScript = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type @"
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public class NshIsolatedDesktopRunner {
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr CreateDesktop(string lpszDesktop, IntPtr lpszDevice, IntPtr pDevmode, uint dwFlags, uint dwDesiredAccess, IntPtr lpsa);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool CloseDesktop(IntPtr hDesktop);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct SECURITY_ATTRIBUTES {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        public bool bInheritHandle;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CreateProcess(
        string lpApplicationName, string lpCommandLine,
        IntPtr lpProcessAttributes, IntPtr lpThreadAttributes,
        bool bInheritHandles, uint dwCreationFlags,
        IntPtr lpEnvironment, string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CreatePipe(out IntPtr hReadPipe, out IntPtr hWritePipe, ref SECURITY_ATTRIBUTES lpPipeAttributes, uint nSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool WriteFile(IntPtr hFile, byte[] lpBuffer, uint nNumberOfBytesToWrite, out uint lpNumberOfBytesWritten, IntPtr lpOverlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool ReadFile(IntPtr hFile, byte[] lpBuffer, uint nNumberOfBytesToRead, out uint lpNumberOfBytesRead, IntPtr lpOverlapped);

    public static int Run(string commandLine, string workDir, string stdinText, uint timeoutMs, out string output) {
        const uint GENERIC_ALL = 0x10000000;
        const uint HANDLE_FLAG_INHERIT = 1;
        const int STARTF_USESTDHANDLES = 0x00000100;
        const uint CREATE_NO_WINDOW = 0x08000000;
        const uint WAIT_TIMEOUT = 0x00000102;

        string deskName = "nsh_isolated_" + Guid.NewGuid().ToString("N").Substring(0, 8);
        IntPtr hDesk = CreateDesktop(deskName, IntPtr.Zero, IntPtr.Zero, 0, GENERIC_ALL, IntPtr.Zero);
        if (hDesk == IntPtr.Zero) {
            output = "CreateDesktop failed: " + Marshal.GetLastWin32Error();
            return -1;
        }
        try {
            var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf<SECURITY_ATTRIBUTES>(), bInheritHandle = true };
            IntPtr inR, inW, outR, outW;
            CreatePipe(out inR, out inW, ref sa, 0);
            CreatePipe(out outR, out outW, ref sa, 0);
            SetHandleInformation(inW, HANDLE_FLAG_INHERIT, 0);
            SetHandleInformation(outR, HANDLE_FLAG_INHERIT, 0);

            var si = new STARTUPINFO();
            si.cb = Marshal.SizeOf<STARTUPINFO>();
            si.lpDesktop = deskName;
            si.dwFlags = STARTF_USESTDHANDLES;
            si.hStdInput = inR;
            si.hStdOutput = outW;
            si.hStdError = outW;

            PROCESS_INFORMATION pi;
            bool ok = CreateProcess(null, commandLine, IntPtr.Zero, IntPtr.Zero, true, CREATE_NO_WINDOW, IntPtr.Zero, workDir, ref si, out pi);
            CloseHandle(inR);
            CloseHandle(outW);
            if (!ok) {
                int err = Marshal.GetLastWin32Error();
                CloseHandle(inW);
                CloseHandle(outR);
                output = "CreateProcess failed: " + err;
                return -2;
            }

            byte[] inBytes = Encoding.UTF8.GetBytes(stdinText ?? "");
            uint written;
            if (inBytes.Length > 0) WriteFile(inW, inBytes, (uint)inBytes.Length, out written, IntPtr.Zero);
            CloseHandle(inW);

            var ms = new MemoryStream();
            byte[] buf = new byte[4096];
            uint read;
            while (ReadFile(outR, buf, (uint)buf.Length, out read, IntPtr.Zero) && read > 0) {
                ms.Write(buf, 0, (int)read);
            }
            CloseHandle(outR);

            uint waitRes = WaitForSingleObject(pi.hProcess, timeoutMs);
            if (waitRes == WAIT_TIMEOUT) {
                TerminateProcess(pi.hProcess, 124);
                CloseHandle(pi.hProcess);
                CloseHandle(pi.hThread);
                output = Encoding.UTF8.GetString(ms.ToArray()) + "\\n[win-isolated-nsh] timed out";
                return 124;
            }
            uint code = 0;
            GetExitCodeProcess(pi.hProcess, out code);
            CloseHandle(pi.hProcess);
            CloseHandle(pi.hThread);
            output = Encoding.UTF8.GetString(ms.ToArray());
            return (int)code;
        } finally {
            CloseDesktop(hDesk);
        }
    }
}
"@
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$cmdLine = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:NSH_ISOLATED_CMD_B64))
$workDir = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:NSH_ISOLATED_CWD_B64))
$stdinText = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:NSH_ISOLATED_STDIN_B64))
$out = ""
$rc = [NshIsolatedDesktopRunner]::Run($cmdLine, $workDir, $stdinText, [uint32]${timeoutMs}, [ref]$out)
if ($out) { [Console]::Out.Write($out) }
exit $rc
`;

const encodedPs = Buffer.from(psScript, "utf16le").toString("base64");
const res = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedPs], {
  cwd: workDir,
  env: {
    ...env,
    NSH_ISOLATED_CMD_B64: Buffer.from(commandLine, "utf8").toString("base64"),
    NSH_ISOLATED_CWD_B64: Buffer.from(workDir, "utf8").toString("base64"),
    NSH_ISOLATED_STDIN_B64: Buffer.from(stdinText, "utf8").toString("base64"),
  },
  windowsHide: true,
  stdio: "inherit",
});

process.exit(res.status ?? 1);
