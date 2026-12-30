#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, watch, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildHotManifest, cmdPublishHot, cmdServe, initSigningKeys, readFeedState, requireRestartCapability } from "./updater.mjs";

const script = fileURLToPath(import.meta.url);
const src = resolve(import.meta.dirname, "..");
const home = join(src, ".nsh-update-feed");
const app = join(home, "app");
const feedDir = join(home, "local");
const keysDir = join(src, ".nsh-updater-keys", "local");
const current = join(feedDir, "current");
const windows = join(home, "windows");
const baseExe = join(windows, "PiDeck NSH", "PiDeck NSH.exe");
const profile = join(windows, "base-runtime.json");
const rebuild = "请运行 node scripts/local-updater.mjs base 重打基座，并使用新生成的 PiDeck NSH.exe";
const verifyRoot = join(keysDir, "root.pub");
const id = "com.ayuayue.pideck-nsh.local";
const host = "127.0.0.1";
const port = 4173;
const url = `http://${host}:${port}/latest.json`;
const read = (path) => readFileSync(path, "utf8").trim();
const inputs = ["ui", "assets"];

function prepareApp(base) {
  const config = JSON.parse(read(join(src, "nsh.json")));
  requireRestartCapability(config.capabilities);
  const metadata = join(windows, "PiDeck NSH", "nsh", "assets", "nsh-updater.json");
  const shell = existsSync(metadata) ? JSON.parse(read(metadata)) : null;
  if (!base && !shell) {
    throw new Error("请先用 node scripts/local-updater.mjs base 生成本机基座");
  }
  if (base && !shell && !existsSync(join(feedDir, "state.json")) &&
      (!existsSync(keysDir) || !readdirSync(keysDir).length)) {
    initSigningKeys({ keysDir, days: 3650 }, id);
  }
  const publicKey = read(join(keysDir, "manifest.pub"));
  const root = read(join(keysDir, "root.pub"));
  if (shell && (shell.id !== id || shell.url !== url || shell.publicKey !== publicKey || !shell.packages?.roots?.includes(root))) {
    throw new Error("本机基座与签名密钥不匹配，已停止发布");
  }
  config.id = id;
  config.name = "PiDeck NSH";
  // NSH 优先加载比基座新的缓存包，重打后不能再被旧权限、旧代码的热更包覆盖。
  config.build = Math.max(config.build || 1, shell?.build || 0, base ? readFeedState(feedDir).lastBuild : 0);
  config.updater = {
    url, channels: { stable: url, beta: url }, source: "runtime", allowHttp: true, publicKey,
    packages: { roots: [root], source: "runtime", allowHttp: true },
  };
  // NSH 从入口旁读取 nsh.json，使用独立副本，避免改动正式发布配置。
  mkdirSync(app, { recursive: true });
  // Rust 在编译时嵌入 mobile-web；它不是可单独热更的 UI 资源。
  for (const dir of [...inputs, "ext", "mobile-web"]) {
    const dest = join(app, dir);
    rmSync(dest, { recursive: true, force: true });
    cpSync(join(src, dir), dest, { recursive: true, filter: (p) => p !== join(src, "ext", "pideck-core", "target") });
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
  const path = join(dir, "PiDeck NSH", "nsh", "capabilities.json");
  requireRestartCapability(existsSync(path) ? JSON.parse(read(path)) : null, rebuild);
}

async function baseParts() {
  if (!existsSync(profile) || !existsSync(baseExe)) throw new Error(`缺少本机基座或运行时记录。${rebuild}`);
  const { sha256, parts } = JSON.parse(read(profile));
  if (!Array.isArray(parts) || sha256 !== await exeHash(baseExe)) throw new Error(`本机基座与运行时记录不匹配。${rebuild}`);
  checkPackagedRestart(windows);
  return parts;
}

export function createDevShortcut(exe, desktop = "") {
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
    env: { ...process.env, PIDECK_SHORTCUT_EXE: exe, PIDECK_SHORTCUT_DIR: desktop },
    stdio: "pipe",
    windowsHide: true,
    timeout: 15_000,
  });
}

export async function packageBase(outDir = windows) {
  const config = prepareApp(true);
  const temp = mkdtempSync(join(home, "base-check-"));
  try {
    // 基座和探测包必须使用同一份 app 副本；不能把上一次热更的需求当作基座能力。
    const { pkg } = buildHotManifest({
      keysDir, feedDir: temp, build: config.build, previousPackages: [], verifyRoot,
    }, app);
    const parts = packageParts(pkg);
    execFileSync(process.env.NSH_BIN || "nsh", ["package", "--target", "windows", "--out", outDir],
      { cwd: app, stdio: "inherit", env: { ...process.env, PIDECK_NSH_LOCAL_BASE: "1" } });
    checkPackagedRestart(outDir);
    const exe = join(outDir, "PiDeck NSH", "PiDeck NSH.exe");
    writeFileSync(join(outDir, "base-runtime.json"), `${JSON.stringify({ sha256: await exeHash(exe), parts })}\n`);
    console.log(`基座运行时模块：${parts.join(", ") || "无可选模块"}。请启动 ${exe}（不会替换已安装版本）`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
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
  console.log(`兼容性检查针对 ${baseExe}，已安装的旧基座不会自动替换。`);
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

async function main([command = "watch", ...notes]) {
  switch (command) {
    case "base":
      await packageBase();
      if (process.platform === "win32") {
        try {
          createDevShortcut(baseExe);
          console.log("桌面快捷方式 PiDeck Dev 已就绪。");
        } catch (error) {
          const reason = error.stderr?.toString().trim().split(/\r?\n/)[0] || error.message;
          console.warn(`基座已生成，但未创建桌面快捷方式 PiDeck Dev：${reason}。可直接运行 ${baseExe}。`);
        }
      }
      break;
    case "hot":
      await publish(notes.join(" "), process.env.PIDECK_WATCH_BUILD !== "1");
      break;
    case "serve":
      await serve();
      break;
    case "watch":
      await serve();
      console.log("正在监听 App.tsx、ui/、assets/，按 Ctrl+C 停止。");
      watchSources(src, async () => {
        // 构建在子进程中同步执行，下载和保存事件仍由父进程处理。
        const child = spawn(process.execPath, [script, "hot"], {
          stdio: "inherit", env: { ...process.env, PIDECK_WATCH_BUILD: "1" },
        });
        const [status] = await once(child, "exit");
        if (status !== 0) throw new Error(`exit ${status}`);
      });
      break;
    default:
      throw new Error("用法 node scripts/local-updater.mjs [watch | hot [说明] | serve | base]");
  }
}

if (process.argv[1] === script) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
