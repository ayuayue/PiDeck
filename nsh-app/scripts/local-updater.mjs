#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync,
  renameSync, rmSync, watch, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cmdPublishHot, cmdServe, initSigningKeys } from "./updater.mjs";

const script = fileURLToPath(import.meta.url);
const src = resolve(import.meta.dirname, "..");
const home = join(src, ".nsh-update-feed");
const app = join(home, "app");
const feedDir = join(home, "local");
const keysDir = join(src, ".nsh-updater-keys", "local");
const current = join(feedDir, "current");
const id = "com.ayuayue.pideck-nsh.local";
const host = "127.0.0.1";
const port = 4173;
const url = `http://${host}:${port}/latest.json`;
const read = (path) => readFileSync(path, "utf8").trim();
const inputs = ["ui", "assets"];

function prepareApp(base) {
  const config = JSON.parse(read(join(src, "nsh.json")));
  const metadata = join(home, "windows", "PiDeck NSH", "nsh", "assets", "nsh-updater.json");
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
  config.build = Math.max(config.build || 1, shell?.build || 0);
  config.updater = {
    url, channels: { stable: url, beta: url }, source: "runtime", allowHttp: true, publicKey,
    packages: { roots: [root], source: "runtime", allowHttp: true },
  };
  // NSH 从入口旁读取 nsh.json，使用独立副本，避免改动正式发布配置。
  mkdirSync(app, { recursive: true });
  for (const dir of [...inputs, "ext"]) {
    const dest = join(app, dir);
    rmSync(dest, { recursive: true, force: true });
    cpSync(join(src, dir), dest, { recursive: true, filter: (p) => p !== join(src, "ext", "pideck-core", "target") });
  }
  for (const file of ["App.tsx", "nsh.lock", "tsconfig.json"]) copyFileSync(join(src, file), join(app, file));
  writeFileSync(join(app, "nsh.json"), `${JSON.stringify(config, null, 2)}\n`);
  process.env.CARGO_TARGET_DIR = join(src, "target");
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

function publish(notes, archive) {
  prepareApp(false);
  const outDir = join(feedDir, "next");
  // 连续保存只轮换 current 与 current.previous，手动发布仍会归档。
  const previousPackages = existsSync(current) ? readdirSync(current)
    .filter((file) => file.endsWith(".nshpkg") && !existsSync(join(feedDir, "history", "packages", file)))
    .map((file) => join(current, file)) : [];
  cmdPublishHot({
    keysDir, feedDir, outDir, notes, previousPackages, archive, verifyRoot: join(keysDir, "root.pub"),
  }, app);
  replaceFeed(outDir, current);
  console.log(`本机更新已就绪 ${url}`);
}

async function serve() {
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
      prepareApp(true);
      execFileSync(process.env.NSH_BIN || "nsh", ["package", "--target", "windows", "--out", join(home, "windows")],
        { cwd: app, stdio: "inherit" });
      break;
    case "hot":
      publish(notes.join(" "), process.env.PIDECK_WATCH_BUILD !== "1");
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
