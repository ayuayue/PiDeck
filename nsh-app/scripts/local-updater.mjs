#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, watch, writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Worker, isMainThread, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { checkNsh } from "./nsh-version.mjs";
import { buildHotManifest, cmdPublishHot, cmdServe, initSigningKeys, readFeedState, requireRestartCapability } from "./updater.mjs";

const script = fileURLToPath(import.meta.url);
const src = resolve(import.meta.dirname, "..");
const home = join(src, ".nsh-update-feed");
const app = join(home, "app");
const feedDir = join(home, "local");
const keysDir = join(src, ".nsh-updater-keys", "local");
const current = join(feedDir, "current");
const windows = join(home, "windows");
const pending = `${windows}.pending`;
const devName = "PiDeck Dev";
// 已打好的旧基座和待切换包仍可使用；只为新包改名，不改写现有产物。
function baseName(dir) {
  if (existsSync(join(dir, devName))) return devName;
  return existsSync(join(dir, "PiDeck NSH")) ? "PiDeck NSH" : devName;
}
const baseDir = dir => join(dir, baseName(dir));
const exePath = dir => join(baseDir(dir), `${baseName(dir)}.exe`);
const baseExe = () => exePath(windows);
const retry = "新包已保留，运行 node scripts/local-updater.mjs base --retry 重试切换，无需编译。";
const rebuild = "请运行 node scripts/local-updater.mjs base 重打基座，并使用新生成的 PiDeck Dev.exe";
const verifyRoot = join(keysDir, "root.pub");
const id = "com.ayuayue.pideck-nsh.local";
const host = "127.0.0.1";
const port = 4173;
const url = `http://${host}:${port}/latest.json`;
const read = (path) => readFileSync(path, "utf8").trim();
const inputs = ["ui", "assets", "examples/ui-plugins"];

function shellInfo(dir) {
  const path = join(baseDir(dir), "nsh", "assets", "nsh-updater.json");
  if (!existsSync(path)) return null;
  const shell = JSON.parse(read(path));
  if (shell.id !== id || shell.url !== url || shell.publicKey !== read(join(keysDir, "manifest.pub")) || !shell.packages?.roots?.includes(read(verifyRoot))) {
    throw new Error("本机基座与签名密钥不匹配，已停止操作");
  }
  return shell;
}

function prepareApp(base) {
  const config = JSON.parse(read(join(src, "nsh.json")));
  requireRestartCapability(config.capabilities);
  const shell = shellInfo(windows);
  if (!base && !shell) {
    throw new Error("请先用 node scripts/local-updater.mjs base 生成本机基座");
  }
  if (base && !shell && !existsSync(join(feedDir, "state.json")) &&
      (!existsSync(keysDir) || !readdirSync(keysDir).length)) {
    initSigningKeys({ keysDir, days: 3650 }, id);
  }
  const publicKey = read(join(keysDir, "manifest.pub"));
  const root = read(join(keysDir, "root.pub"));
  config.id = id;
  config.name = devName;
  config.window = { ...config.window, title: devName };
  // NSH 优先加载比基座新的缓存包，重打后不能再被旧权限、旧代码的热更包覆盖。
  config.build = Math.max(config.build || 1, shell?.build || 0, base ? readFeedState(feedDir).lastBuild : 0);
  config.updater = {
    url, channels: { stable: url, beta: url }, source: "runtime", allowHttp: true, publicKey,
    packages: { roots: [root], source: "runtime", allowHttp: true },
  };
  // NSH 从入口旁读取 nsh.json，使用独立副本，避免改动正式发布配置。
  mkdirSync(app, { recursive: true });
  // Rust 嵌入 mobile-web；UI 预览入口的类型检查依赖 testing，复制源码但排除其缓存。
  for (const dir of [...inputs, "testing", "ext", "mobile-web"]) {
    const dest = join(app, dir);
    rmSync(dest, { recursive: true, force: true });
    cpSync(join(src, dir), dest, { recursive: true, filter: (p) =>
      p !== join(src, "ext", "pideck-core", "target") && p !== join(src, "testing", ".nsh") });
  }
  for (const file of ["App.tsx", "nsh.lock", "tsconfig.json"]) copyFileSync(join(src, file), join(app, file));
  writeFileSync(join(app, "nsh.json"), `${JSON.stringify(config, null, 2)}\n`);
  process.env.CARGO_TARGET_DIR = join(src, "target");
  return config;
}

// NSH 允许省略空 parts；缺少整个 package 不能视作无依赖。
function packageParts(pkg) {
  const parts = pkg?.parts === undefined ? [] : pkg.parts;
  if (!Number.isInteger(pkg?.build) || !Array.isArray(parts) || parts.some((part) => typeof part !== "string" || !part)) {
    throw new Error("本机更新清单的 package.build 或 package.parts 无效");
  }
  return parts;
}

export function checkRuntimeParts(available, pkg) {
  const missing = packageParts(pkg).filter((part) => !available.includes(part));
  if (missing.length) {
    throw new Error(`热更 build ${pkg.build} 不兼容，本机基座缺少运行时模块：${missing.join(", ")}。${rebuild}`);
  }
}

// 同一 build 可多次重打，不能只凭 build 号复用基座记录。
async function exeHash(exe) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(exe)) hash.update(chunk);
  return hash.digest("hex");
}

function checkPackagedRestart(dir) {
  const path = join(baseDir(dir), "nsh", "capabilities.json");
  requireRestartCapability(existsSync(path) ? JSON.parse(read(path)) : null, rebuild);
}

async function baseParts(dir = windows) {
  const profile = join(dir, "base-runtime.json");
  const exe = exePath(dir);
  if (!existsSync(profile) || !existsSync(exe)) throw new Error(`缺少本机基座或运行时记录。${rebuild}`);
  const { sha256, parts } = JSON.parse(read(profile));
  if (!Array.isArray(parts) || parts.some(part => typeof part !== "string" || !part) || sha256 !== await exeHash(exe)) {
    throw new Error(`本机基座与运行时记录不匹配。${rebuild}`);
  }
  checkPackagedRestart(dir);
  return parts;
}

export function createDevShortcut(exe, desktop = "", previousExe = "") {
  // 路径作为数据传入，避免空格、引号和 PowerShell 元字符参与命令解析。
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference = 'Stop'
    $dir = $env:PIDECK_SHORTCUT_DIR
    if (!$dir) { $dir = [Environment]::GetFolderPath('DesktopDirectory') }
    $path = Join-Path $dir 'PiDeck Dev.lnk'
    $exe = $env:PIDECK_SHORTCUT_EXE
    $shell = New-Object -ComObject WScript.Shell
    if (Test-Path -LiteralPath $path) {
      $existing = $shell.CreateShortcut($path)
      if ($existing.TargetPath -eq $exe -and !$existing.Arguments) { return }
      if ($env:PIDECK_SHORTCUT_PREVIOUS -and $existing.TargetPath -eq $env:PIDECK_SHORTCUT_PREVIOUS -and !$existing.Arguments -and $existing.WorkingDirectory -eq [IO.Path]::GetDirectoryName($env:PIDECK_SHORTCUT_PREVIOUS)) {
        $existing.TargetPath = $exe
        $existing.WorkingDirectory = [IO.Path]::GetDirectoryName($exe)
        $existing.Save()
        return
      }
      throw 'PiDeck Dev.lnk already exists with a different target or arguments.'
    }
    $tmp = Join-Path $dir ([guid]::NewGuid().ToString() + '.lnk')
    try {
      $link = $shell.CreateShortcut($tmp)
      $link.TargetPath = $exe
      $link.WorkingDirectory = [IO.Path]::GetDirectoryName($exe)
      $link.Save()
      [IO.File]::Move($tmp, $path)
    } finally {
      if (Test-Path -LiteralPath $tmp) { [IO.File]::Delete($tmp) }
    }
  `], {
    env: { ...process.env, PIDECK_SHORTCUT_EXE: exe, PIDECK_SHORTCUT_DIR: desktop, PIDECK_SHORTCUT_PREVIOUS: previousExe },
    stdio: "pipe",
    windowsHide: true,
    timeout: 15_000,
  });
}

async function packageBase() {
  const nsh = process.env.NSH_BIN || "nsh";
  checkNsh(nsh);
  const config = prepareApp(true);
  const temp = mkdtempSync(join(home, "base-check-"));
  const outDir = join(temp, "windows");
  try {
    // 基座和探测包必须使用同一份 app 副本；不能把上一次热更的需求当作基座能力。
    const { pkg } = buildHotManifest({
      keysDir, feedDir: temp, build: config.build, previousPackages: [], verifyRoot,
    }, app);
    const parts = packageParts(pkg);
    execFileSync(nsh, ["package", "--target", "windows", "--out", outDir],
      { cwd: app, stdio: "inherit", env: { ...process.env, PIDECK_NSH_LOCAL_BASE: "1" } });
    const sha256 = await exeHash(exePath(outDir));
    writeFileSync(join(outDir, "base-runtime.json"), `${JSON.stringify({ sha256, parts })}\n`);
    await validateBase(outDir, config.build);
    // 重打失败时保留上次可重试的包，直到新产物完整落盘。
    replaceFeed(outDir, pending);
    rmSync(`${pending}.previous`, { recursive: true, force: true });
    console.log(`新基座 build ${config.build} 已验证，运行时模块：${parts.join(", ") || "无可选模块"}。`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

async function validateBase(dir, expectedBuild) {
  await baseParts(dir);
  const shell = shellInfo(dir);
  const resources = join(baseDir(dir), "nsh");
  if (!Number.isInteger(shell?.build) || (expectedBuild !== undefined && shell.build !== expectedBuild) ||
      JSON.parse(read(join(resources, "app.json"))).id !== id || !existsSync(join(resources, "bundle.nshc"))) {
    throw new Error(`开发基座产物不完整或版本不匹配。${rebuild}`);
  }
  const floor = Math.max(readFeedState(feedDir).lastBuild, shellInfo(windows)?.build || 0);
  if (shell.build < floor) throw new Error(`待切换基座落后于本机 build ${floor}。${rebuild}`);
}

// 两次查询间用户可能已重启应用。关闭前同时核对路径、PID 和创建时间。
export function windowsBaseProcess(exe, token = "") {
  try {
    return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
      $ErrorActionPreference = 'Stop'
      $exe = [IO.Path]::GetFullPath($env:PIDECK_BASE_EXE)
      $name = [IO.Path]::GetFileNameWithoutExtension($exe)
      $targets = @([Diagnostics.Process]::GetProcessesByName($name) | Where-Object { !$_.HasExited -and $_.MainModule.FileName -eq $exe })
      if ($targets.Count -gt 1) { throw 'Multiple instances at the target path.' }
      if ($targets.Count -eq 0) { return }
      $app = $targets[0]
      $key = "$($app.Id):$($app.StartTime.ToUniversalTime().Ticks)"
      if (!$env:PIDECK_BASE_TOKEN) { Write-Output $key; return }
      if ($key -ne $env:PIDECK_BASE_TOKEN -or $app.MainModule.FileName -ne $exe) { throw 'Target instance changed.' }
      if (!$app.CloseMainWindow()) { throw 'No accessible main window.' }
      if (!$app.WaitForExit(15000)) { throw 'Timed out waiting for exit.' }
    `], {
      env: { ...process.env, PIDECK_BASE_EXE: exe, PIDECK_BASE_TOKEN: token },
      encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 25_000,
    }).trim();
  } catch (error) {
    const reason = error.stderr?.trim().split(/\r?\n/)[0] || error.code;
    throw new Error(`无法确认开发版已退出（${reason}），请保存工作并从托盘退出 PiDeck Dev。`, { cause: error });
  }
}

async function confirmSwitch() {
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(`即将关闭并重开 ${baseExe()}，请保存工作并结束运行中的会话。确认切换？[y/N] `);
    return /^(y|yes)$/i.test(answer.trim());
  } finally {
    prompt.close();
  }
}

const desktop = {
  running: () => process.platform === "win32" && existsSync(baseExe()) && windowsBaseProcess(baseExe()),
  confirm: confirmSwitch,
  close(token) {
    windowsBaseProcess(baseExe(), token);
    if (windowsBaseProcess(baseExe())) throw new Error("目标路径又有开发版在运行，已停止切换。");
  },
  async launch() {
    const exe = baseExe();
    const child = spawn(exe, [], { cwd: dirname(exe), detached: true, stdio: "ignore" });
    await once(child, "spawn");
    child.unref();
  },
};

export async function switchBase(actions = desktop) {
  if (!existsSync(pending)) throw new Error(`没有待切换基座。${rebuild}`);
  await validateBase(pending);
  const token = actions.running();
  if (token) {
    if (!await actions.confirm()) throw new Error(`已取消切换，未请求退出。${retry}`);
    // 确认可能等很久，关闭旧进程前重新验证待切换的文件。
    await validateBase(pending);
  }
  try {
    if (token) await actions.close(token);
    replaceFeed(pending, windows);
    if (token) {
      try {
        await actions.launch();
      } catch (error) {
        renameSync(windows, pending);
        renameSync(`${windows}.previous`, windows);
        throw new Error(`新版启动失败，已恢复旧目录：${error.message}`);
      }
    }
  } catch (error) {
    if (existsSync(pending)) throw new Error(`${error.message}\n${retry}`, { cause: error });
    throw error;
  }
  console.log(`基座已切换。${token ? "已请求重新启动 PiDeck Dev。" : `请启动 ${baseExe()}`}`);
}

export function replaceFeed(next, live) {
  const previous = `${live}.previous`;
  if (existsSync(live)) {
    rmSync(previous, { recursive: true, force: true });
    renameSync(live, previous);
  }
  try {
    renameSync(next, live);
  } catch (error) {
    if (existsSync(previous)) renameSync(previous, live);
    throw error;
  }
}

async function publish(notes, archive) {
  const parts = await baseParts();
  prepareApp(false);
  const outDir = join(feedDir, "next");
  // 连续保存只轮换 current 与 current.previous，手动发布仍会归档。
  const previousPackages = existsSync(current) ? readdirSync(current)
    .filter((file) => file.endsWith(".nshpkg") && !existsSync(join(feedDir, "history", "packages", file)))
    .map((file) => join(current, file)) : [];
  cmdPublishHot({
    keysDir, feedDir, outDir, notes, previousPackages, archive, verifyRoot,
    checkPackage: (pkg) => checkRuntimeParts(parts, pkg),
  }, app);
  replaceFeed(outDir, current);
  console.log(`本机更新已就绪 ${url}`);
}

async function serve() {
  const parts = await baseParts();
  const manifest = join(current, "latest.json");
  if (existsSync(manifest)) checkRuntimeParts(parts, JSON.parse(read(manifest)).package);
  console.log(`兼容性检查针对 ${baseExe()}，已安装的旧基座不会自动替换。`);
  const server = cmdServe({ host, port, feedDir });
  try {
    await once(server, "listening");
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
    const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "error" });
    if (!response.ok || (await response.text()).trim() !== read(join(current, "latest.json"))) {
      throw new Error(`端口 ${port} 已被其他服务占用`);
    }
    console.log(`复用本机更新源 ${url}`);
  }
}

export function watchSources(dir, build, delay = 800) {
  let timer;
  let busy = false;
  let pending = false;
  async function flush() {
    if (busy) {
      pending = true;
      return;
    }
    busy = true;
    try {
      await build();
    } catch (error) {
      console.error("本次发布失败，保留上一次更新。保存文件后重试。", error.message);
    } finally {
      busy = false;
      if (pending) schedule();
    }
  }
  function schedule() {
    pending = false;
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  }
  const watchers = inputs.map((name) => watch(join(dir, name), { recursive: true }, schedule));
  watchers.push(watch(dir, (_, file) => {
    if (file === "App.tsx") schedule();
  }));
  schedule();
  return () => {
    for (const watcher of watchers) watcher.close();
    pending = false;
    clearTimeout(timer);
  };
}

// 使用系统随进程释放的管道锁，Ctrl+C 或异常退出都不会遗留 PID 文件。
export async function lockUpdater(dir) {
  const key = createHash("sha256").update(process.platform === "win32" ? dir.toLowerCase() : dir).digest("hex").slice(0, 24);
  const pipe = process.platform === "win32" ? `\\\\.\\pipe\\pideck-update-${key}` : `/tmp/pideck-update-${key}.sock`;
  const server = createServer(socket => socket.destroy());
  try {
    await once(server.listen(pipe), "listening");
  } catch (error) {
    if (error.code === "EADDRINUSE") throw new Error("已有本地更新任务运行，请先停止监听或等待打包、发包结束。");
    throw error;
  }
  return server.unref();
}

async function main([command = "watch", ...notes]) {
  if (["base", "hot", "watch"].includes(command)) await lockUpdater(src);
  switch (command) {
    case "base": {
      if (notes.length && (notes.length !== 1 || notes[0] !== "--retry")) throw new Error("用法 node scripts/local-updater.mjs base [--retry]");
      if (!existsSync(windows) && existsSync(`${windows}.previous`)) renameSync(`${windows}.previous`, windows);
      const previousExe = baseExe();
      if (!notes.length) await packageBase();
      await switchBase();
      if (process.platform === "win32") {
        try {
          createDevShortcut(baseExe(), "", previousExe);
          console.log("桌面快捷方式 PiDeck Dev 已就绪。");
        } catch (error) {
          const reason = error.stderr?.toString().trim().split(/\r?\n/)[0] || error.message;
          console.warn(`基座已生成，但未创建桌面快捷方式 PiDeck Dev：${reason}。可直接运行 ${baseExe()}。`);
        }
      }
      break;
    }
    case "hot":
      await publish(notes.join(" "), true);
      break;
    case "serve":
      await serve();
      break;
    case "watch":
      await serve();
      console.log(`正在监听 App.tsx、${inputs.map(name => `${name}/`).join("、")}，按 Ctrl+C 停止。`);
      watchSources(src, async () => {
        // 同一进程持锁，工作线程执行同步构建，主线程继续响应下载和保存。
        const worker = new Worker(new URL(import.meta.url), { workerData: "watch-hot" });
        const [status] = await once(worker, "exit");
        if (status !== 0) throw new Error(`exit ${status}`);
      });
      break;
    default:
      throw new Error("用法 node scripts/local-updater.mjs [watch | hot [说明] | serve | base [--retry]]");
  }
}

if (!isMainThread && workerData === "watch-hot") {
  await publish("", false);
} else if (process.argv[1] === script) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
