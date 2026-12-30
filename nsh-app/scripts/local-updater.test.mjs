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
import { checkRuntimeParts, createDevShortcut, replaceFeed, watchSources } from "./local-updater.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pideck-local-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["ui/nested", "assets", "current"]) mkdirSync(join(root, dir), { recursive: true });
  return root;
}

test("热更包文件名不含空格，避免更新器拒绝 URI", () => {
  assert.equal(packageFileName({ name: "PiDeck NSH" }, "0.1.0", 11), "PiDeck-NSH-0.1.0-b11.nshpkg");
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
  writeFileSync(join(root, "nsh.json"), JSON.stringify({ name: "PiDeck NSH", version: "0.1.0" }));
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
  const archived = join(root, "history/packages/PiDeck-NSH-0.1.0-b13.nshpkg");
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
});

test("基座打包副本包含 Rust 编译时嵌入的 mobile-web", (t) => {
  const root = fixture(t);
  const keys = join(root, ".nsh-updater-keys/local");
  for (const dir of ["scripts", "ext", "mobile-web", ".nsh-updater-keys/local"]) mkdirSync(join(root, dir), { recursive: true });
  for (const file of ["local-updater.mjs", "updater.mjs"]) copyFileSync(join(import.meta.dirname, file), join(root, "scripts", file));
  for (const file of ["App.tsx", "nsh.lock", "tsconfig.json", "mobile-web/index.html"]) writeFileSync(join(root, file), "fixture");
  writeFileSync(join(root, "nsh.json"), JSON.stringify({ capabilities: { application: true } }));
  for (const file of ["manifest.pub", "root.pub"]) writeFileSync(join(keys, file), "fixture");
  // 在复制后、调用 NSH 前停于缺失签名材料，不做真正的打包。
  const result = childProcess.spawnSync(process.execPath, ["scripts/local-updater.mjs", "base"], {
    cwd: root, encoding: "utf8", env: { ...process.env, NSH_BIN: join(root, "no-nsh") },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /缺少更新签名密钥/);
  assert.equal(readFileSync(join(root, ".nsh-update-feed/app/mobile-web/index.html"), "utf8"), "fixture");
});

test("serve 在启动服务前拒绝旧基座、过期记录和已有的不兼容清单", (t) => {
  const root = fixture(t);
  const scripts = join(root, "scripts");
  const home = join(root, ".nsh-update-feed");
  const windows = join(home, "windows");
  const current = join(home, "local/current");
  mkdirSync(scripts);
  for (const file of ["local-updater.mjs", "updater.mjs"]) copyFileSync(join(import.meta.dirname, file), join(scripts, file));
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
  } finally {
    close();
  }
});
