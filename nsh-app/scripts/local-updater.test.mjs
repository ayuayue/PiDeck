import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { cmdPublishHot, packageFileName } from "./updater.mjs";
import { pathToFileURL } from "node:url";
import { checkRuntimeParts, createDevShortcut, replaceFeed, watchSources, lockUpdater } from "./local-updater.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pideck-local-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["ui/nested", "assets", "examples/ui-plugins", "current"]) mkdirSync(join(root, dir), { recursive: true });
  return root;
}

function copyUpdaterScripts(dir) {
  for (const file of ["local-updater.mjs", "updater.mjs", "nsh-version.mjs"]) {
    copyFileSync(join(import.meta.dirname, file), join(dir, file));
  }
}

test("热更包文件名不含空格，避免更新器拒绝 URI", () => {
  assert.equal(packageFileName({ name: "PiDeck Dev" }, "0.1.0", 11), "PiDeck-Dev-0.1.0-b11.nshpkg");
  assert.equal(packageFileName({}, "0.1.0", 1), "PiDeck-0.1.0-b1.nshpkg");
});

test("仅比较需要的运行时模块，允许基座有额外模块和热更包没有可选模块", () => {
  checkRuntimeParts(["crypto", "editor"], { build: 13, parts: ["editor"] });
  checkRuntimeParts([], { build: 13 });
  assert.throws(() => checkRuntimeParts([], { build: 13, parts: "crypto" }), /parts/);
});

test("b13 新增 crypto 时阻止归档和 build 推进，重打基座后同一 build 可发布", (t) => {
  const root = fixture(t);
  const outDir = join(root, "next");
  const state = join(root, "state.json");
  const previous = JSON.stringify({ lastBuild: 12, packages: [], shells: [] });
  writeFileSync(state, previous);
  writeFileSync(join(root, "nsh.json"), JSON.stringify({ name: "PiDeck Dev", version: "0.1.0" }));
  for (const name of ["manifest.secret", "release.secret", "release.cert"]) writeFileSync(join(root, name), "test");
  // 只替换 NSH 子进程，保留真实的清单读取、归档和 build 记账。
  const nsh = t.mock.method(childProcess, "spawnSync", (_, args) => {
    const out = args[args.indexOf("-o") + 1];
    if (args[0] === "publish") writeFileSync(out, "package");
    else {
      assert.equal(args[0], "update-manifest");
      const pkg = { build: 13, version: "0.1.0", url: "test.nshpkg", parts: ["crypto", "editor"] };
      writeFileSync(join(out, "latest.json"), JSON.stringify({ version: pkg.version, package: pkg }));
    }
    return { status: 0 };
  });
  syncBuiltinESMExports();
  t.after(() => {
    nsh.mock.restore();
    syncBuiltinESMExports();
  });
  const publish = (parts) => cmdPublishHot({
    keysDir: root, feedDir: root, outDir, previousPackages: [],
    checkPackage: (pkg) => checkRuntimeParts(parts, pkg),
  }, root);
  const archived = join(root, "history/packages/PiDeck-Dev-0.1.0-b13.nshpkg");
  assert.throws(() => publish(["editor"]), /build 13.*crypto.*local-updater\.mjs base/);
  assert.equal(readFileSync(state, "utf8"), previous);
  assert.equal(existsSync(archived), false);
  publish(["editor", "crypto"]);
  assert.equal(JSON.parse(readFileSync(state, "utf8")).lastBuild, 13);
  assert.equal(readFileSync(archived, "utf8"), "package");
});

test("基座和热更必须明确授权应用重启，windows 不能替代 application", () => {
  const config = JSON.parse(readFileSync(join(import.meta.dirname, "../nsh.json"), "utf8"));
  assert.equal(config.capabilities.application, true);
  assert.equal(config.name, "PiDeck");
  assert.equal(config.window.title, "PiDeck");
});

test("基座打包副本包含 mobile-web、UI 依赖的插件示例和测试夹具，不复制测试缓存", (t) => {
  const root = fixture(t);
  const keys = join(root, ".nsh-updater-keys/local");
  for (const dir of ["scripts", "ext", "mobile-web", "testing/.nsh", ".nsh-updater-keys/local"]) mkdirSync(join(root, dir), { recursive: true });
  copyUpdaterScripts(join(root, "scripts"));
  for (const file of ["App.tsx", "nsh.lock", "tsconfig.json", "mobile-web/index.html", "examples/ui-plugins/prompts.json", "testing/fixtureMemory.ts", "testing/fixtureSchedules.ts", "testing/.nsh/cache"]) writeFileSync(join(root, file), "fixture");
  writeFileSync(join(root, "nsh.json"), JSON.stringify({ capabilities: { application: true } }));
  for (const file of ["manifest.pub", "root.pub"]) writeFileSync(join(keys, file), "fixture");
  mkdirSync(join(root, "ext/pideck-core"));
  writeFileSync(join(root, "ext/pideck-core/Cargo.lock"), '[[package]]\nname = "nsh-core"\nversion = "1.2.3"\n');
  // 只模拟 CLI 版本查询；复制后停于缺失签名材料，不做真正的打包。
  writeFileSync(join(root, "cli.mjs"), `import cp from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    cp.execFileSync = (_, args) => {
      if (args.join(" ") !== "--version") throw new Error("unexpected CLI call");
      return "nsh 1.2.3 (fixture)";
    };
    syncBuiltinESMExports();`);
  const result = childProcess.spawnSync(process.execPath, ["--import", "./cli.mjs", "scripts/local-updater.mjs", "base"], {
    cwd: root, encoding: "utf8", env: { ...process.env, NSH_BIN: join(root, "no-nsh") },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /缺少更新签名密钥/);
  assert.equal(readFileSync(join(root, ".nsh-update-feed/app/mobile-web/index.html"), "utf8"), "fixture");
  assert.equal(readFileSync(join(root, ".nsh-update-feed/app/examples/ui-plugins/prompts.json"), "utf8"), "fixture");
  for (const file of ["fixtureMemory.ts", "fixtureSchedules.ts"]) {
    assert.equal(readFileSync(join(root, ".nsh-update-feed/app/testing", file), "utf8"), "fixture");
  }
  assert.equal(existsSync(join(root, ".nsh-update-feed/app/testing/.nsh")), false);
  const config = JSON.parse(readFileSync(join(root, ".nsh-update-feed/app/nsh.json"), "utf8"));
  assert.equal(config.name, "PiDeck Dev");
  assert.equal(config.window.title, "PiDeck Dev");
  assert.equal(config.id, "com.ayuayue.pideck-nsh.local");
  assert.equal(config.updater.url, "http://127.0.0.1:4173/latest.json");
});

test("serve 在启动服务前拒绝旧基座、过期记录和已有的不兼容清单", (t) => {
  const root = fixture(t);
  const scripts = join(root, "scripts");
  const home = join(root, ".nsh-update-feed");
  const windows = join(home, "windows");
  const current = join(home, "local/current");
  mkdirSync(scripts);
  copyUpdaterScripts(scripts);
  mkdirSync(join(windows, "PiDeck NSH"), { recursive: true });
  mkdirSync(current, { recursive: true });
  writeFileSync(join(current, "latest.json"), JSON.stringify({ package: { build: 13, parts: ["crypto"] } }));
  writeFileSync(join(windows, "PiDeck NSH/PiDeck NSH.exe"), "shell");
  function rejectServe(message) {
    const result = childProcess.spawnSync(process.execPath, [join(scripts, "local-updater.mjs"), "serve"], { encoding: "utf8", timeout: 3000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  }
  rejectServe(/缺少本机基座或运行时记录.*local-updater\.mjs base/);
  const profile = join(windows, "base-runtime.json");
  writeFileSync(profile, JSON.stringify({ sha256: "stale", parts: ["crypto"] }));
  rejectServe(/不匹配/);
  writeFileSync(profile, JSON.stringify({ sha256: createHash("sha256").update("shell").digest("hex"), parts: ["editor"] }));
  const resources = join(windows, "PiDeck NSH/nsh");
  mkdirSync(resources, { recursive: true });
  const caps = join(resources, "capabilities.json");
  writeFileSync(caps, JSON.stringify({ windows: {} }));
  rejectServe(/application.*local-updater\.mjs base/);
  writeFileSync(caps, JSON.stringify({ application: true }));
  rejectServe(/build 13.*crypto/);
});

// 单独的更新目录与进程替身，避免触碰真实 PiDeck。
async function stagedBase(t, oldName = "PiDeck Dev", newName = "PiDeck Dev") {
  const root = fixture(t);
  const scripts = join(root, "scripts");
  const home = join(root, ".nsh-update-feed");
  const live = join(home, "windows");
  const next = `${live}.pending`;
  const keys = join(root, ".nsh-updater-keys/local");
  const resources = join(next, newName, "nsh");
  const exe = join(newName, `${newName}.exe`);
  const oldExe = join(oldName, `${oldName}.exe`);
  for (const dir of [scripts, keys, join(home, "local"), join(live, oldName), join(resources, "assets")]) mkdirSync(dir, { recursive: true });
  copyUpdaterScripts(scripts);
  for (const file of ["manifest.pub", "root.pub"]) writeFileSync(join(keys, file), "fixture");
  writeFileSync(join(live, oldExe), "old");
  writeFileSync(join(next, exe), "new");
  writeFileSync(join(next, "base-runtime.json"), JSON.stringify({ sha256: createHash("sha256").update("new").digest("hex"), parts: ["editor"] }));
  writeFileSync(join(resources, "bundle.nshc"), "bundle");
  writeFileSync(join(resources, "app.json"), JSON.stringify({ id: "com.ayuayue.pideck-nsh.local" }));
  writeFileSync(join(resources, "capabilities.json"), JSON.stringify({ application: true }));
  writeFileSync(join(resources, "assets/nsh-updater.json"), JSON.stringify({
    id: "com.ayuayue.pideck-nsh.local", build: 14, url: "http://127.0.0.1:4173/latest.json", publicKey: "fixture", packages: { roots: ["fixture"] },
  }));
  const { switchBase } = await import(pathToFileURL(join(scripts, "local-updater.mjs")).href);
  const calls = [];
  const actions = {
    running: () => "123:456",
    confirm: () => { calls.push("confirm"); return true; },
    close: token => { calls.push(`close ${token}`); },
    launch: () => { calls.push(`launch ${readFileSync(join(live, exe), "utf8")}`); },
  };
  return { home, live, next, exe, oldExe, resources, calls, actions, switchBase };
}

test("旧名称基座可切换到 PiDeck Dev，并保留旧版用于回退", async t => {
  const { live, exe, oldExe, actions, calls, switchBase } = await stagedBase(t, "PiDeck NSH");
  await switchBase(actions);
  assert.deepEqual(calls, ["confirm", "close 123:456", "launch new"]);
  assert.equal(readFileSync(join(live, exe), "utf8"), "new");
  assert.equal(readFileSync(join(`${live}.previous`, oldExe), "utf8"), "old");
  assert.equal(existsSync(join(live, oldExe)), false);
});

test("更名前已打好的待切换包仍可重试，不要求重新编译", async t => {
  const { live, exe, actions, switchBase } = await stagedBase(t, "PiDeck NSH", "PiDeck NSH");
  await switchBase({ ...actions, running: () => "" });
  assert.equal(readFileSync(join(live, exe), "utf8"), "new");
});

test("取消或退出超时保留新包，重试切换后重开原先运行的开发版", async t => {
  const { live, next, exe, actions, calls, switchBase } = await stagedBase(t);
  await assert.rejects(switchBase({ ...actions, confirm: () => false }), /取消/);
  assert.deepEqual(calls, []);
  await assert.rejects(switchBase({ ...actions, close: () => { throw new Error("退出超时"); } }), /退出超时/);
  assert.equal(readFileSync(join(live, exe), "utf8"), "old");
  assert.equal(readFileSync(join(next, exe), "utf8"), "new");
  await switchBase(actions);
  assert.deepEqual(calls, ["confirm", "confirm", "close 123:456", "launch new"]);
  assert.equal(readFileSync(join(`${live}.previous`, exe), "utf8"), "old");
  assert.equal(existsSync(next), false);
});

test("更名后新版进程创建失败恢复旧名称目录，保留完整新包供重试", async t => {
  const { live, next, exe, oldExe, actions, switchBase } = await stagedBase(t, "PiDeck NSH");
  await assert.rejects(switchBase({ ...actions, launch: async () => { throw new Error("spawn failed"); } }), /恢复旧目录/);
  assert.equal(readFileSync(join(live, oldExe), "utf8"), "old");
  assert.equal(readFileSync(join(next, exe), "utf8"), "new");
  await switchBase({ ...actions, running: () => "" });
  assert.equal(readFileSync(join(live, exe), "utf8"), "new");
});

test("等待确认期间新包被更改时不关闭旧进程", async t => {
  const { next, exe, actions, calls, switchBase } = await stagedBase(t);
  await assert.rejects(switchBase({ ...actions, confirm: () => {
    writeFileSync(join(next, exe), "changed");
    return true;
  } }), /不匹配/);
  assert.deepEqual(calls, []);
});

test("未运行的开发版切换后不自行启动", async t => {
  const { live, exe, actions, calls, switchBase } = await stagedBase(t);
  await switchBase({ ...actions, running: () => "" });
  assert.deepEqual(calls, []);
  assert.equal(readFileSync(join(live, exe), "utf8"), "new");
});

test("待切换包损坏、权限丢失或落后于热更时不触碰旧进程", async t => {
  const { home, resources, next, exe, actions, calls, switchBase } = await stagedBase(t);
  writeFileSync(join(next, exe), "modified");
  await assert.rejects(switchBase(actions), /不匹配/);
  writeFileSync(join(next, exe), "new");
  writeFileSync(join(resources, "capabilities.json"), "{}");
  await assert.rejects(switchBase(actions), /application/);
  writeFileSync(join(resources, "capabilities.json"), '{"application":true}');
  writeFileSync(join(home, "local/state.json"), '{"lastBuild":15}');
  await assert.rejects(switchBase(actions), /build 15/);
  assert.deepEqual(calls, []);
});

test("同一工作区的更新命令互斥，释放后可以重新取得锁", async t => {
  const root = fixture(t);
  const lock = await lockUpdater(root);
  try {
    await assert.rejects(lockUpdater(root), /已有.*更新/);
    mkdirSync(join(root, "scripts"));
    copyUpdaterScripts(join(root, "scripts"));
    for (const args of [[], ["watch"], ["hot"], ["base"], ["base", "--retry"]]) {
      const result = childProcess.spawnSync(process.execPath, ["scripts/local-updater.mjs", ...args], {
        cwd: root, encoding: "utf8", timeout: 4000,
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /已有.*更新/);
    }
  } finally {
    lock.close();
  }
  (await lockUpdater(root)).close();
});

test("开发版快捷方式直达本地 EXE，重打可复用且不覆盖其他目标", { skip: process.platform !== "win32" }, (t) => {
  const desktop = fixture(t);
  const exe = join(desktop, "开发版 'PiDeck' & NSH.exe");
  const path = join(desktop, "PiDeck Dev.lnk");
  writeFileSync(exe, "fixture");
  createDevShortcut(exe, desktop);
  const original = readFileSync(path);
  createDevShortcut(exe, desktop);
  assert.deepEqual(readFileSync(path), original);
  assert.throws(() => createDevShortcut(join(desktop, "other.exe"), desktop), /different target/);
  assert.deepEqual(readFileSync(path), original);
});

test("更名时只更新本次替换基座的受管快捷方式", { skip: process.platform !== "win32" }, t => {
  const desktop = fixture(t);
  const oldExe = join(desktop, "PiDeck NSH", "PiDeck NSH.exe");
  const exe = join(desktop, "PiDeck Dev", "PiDeck Dev.exe");
  for (const name of ["PiDeck NSH", "PiDeck Dev"]) mkdirSync(join(desktop, name));
  writeFileSync(oldExe, "old");
  writeFileSync(exe, "new");
  const link = join(desktop, "PiDeck Dev.lnk");
  createDevShortcut(oldExe, desktop);
  assert.throws(() => createDevShortcut(exe, desktop), /different target/);
  createDevShortcut(exe, desktop, oldExe);
  const updated = readFileSync(link);
  createDevShortcut(exe, desktop);
  assert.deepEqual(readFileSync(link), updated);
  assert.throws(() => createDevShortcut(join(desktop, "other.exe"), desktop, oldExe), /different target/);
  assert.deepEqual(readFileSync(link), updated);
});

test("更新源切换失败会恢复旧清单，成功后使用新清单", (t) => {
  const root = fixture(t);
  const live = join(root, "current");
  const next = join(root, "next");
  writeFileSync(join(live, "latest.json"), "old");
  assert.throws(() => replaceFeed(next, live), { code: "ENOENT" });
  assert.equal(readFileSync(join(live, "latest.json"), "utf8"), "old");
  mkdirSync(next);
  writeFileSync(join(next, "latest.json"), "new");
  replaceFeed(next, live);
  assert.equal(readFileSync(join(live, "latest.json"), "utf8"), "new");
  assert.equal(existsSync(next), false);
});

test("保存合并为串行构建，包含构建期间的修改，忽略输出目录", { timeout: 5000 }, async (t) => {
  const root = fixture(t);
  const first = Promise.withResolvers();
  const release = Promise.withResolvers();
  const second = Promise.withResolvers();
  const third = Promise.withResolvers();
  let count = 0;
  const close = watchSources(root, async () => {
    count++;
    if (count === 1) {
      first.resolve();
      await release.promise;
    } else if (count === 2) second.resolve();
    else third.resolve();
  }, 40);
  try {
    await first.promise;
    writeFileSync(join(root, "ui/nested/Chat.tsx"), "a");
    writeFileSync(join(root, "ui/nested/Chat.tsx"), "b");
    await wait(160);
    assert.equal(count, 1);
    release.resolve();
    await second.promise;
    writeFileSync(join(root, "current/latest.json"), "feed");
    writeFileSync(join(root, "Example.test.tsx"), "test");
    mkdirSync(join(root, "mobile-web"));
    writeFileSync(join(root, "mobile-web/app.js"), "native");
    await wait(160);
    assert.equal(count, 2);
    writeFileSync(join(root, "assets/icon.svg"), "svg");
    writeFileSync(join(root, "App.tsx"), "app");
    await third.promise;
    await wait(120);
    assert.equal(count, 3);
    writeFileSync(join(root, "examples/ui-plugins/prompts.json"), "{}");
    await wait(160);
    assert.equal(count, 4);
  } finally {
    close();
  }
});
