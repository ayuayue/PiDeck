import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkNsh, requiredNshVersion } from "./nsh-version.mjs";

test("只接受与 nsh-core 完全一致的 CLI，允许附带提交号", t => {
  const version = requiredNshVersion();
  let output = `nsh ${version} (7b4d3a7)\r\n`;
  const cli = t.mock.method(childProcess, "execFileSync", (bin, args) => {
    assert.equal(bin, "custom-nsh");
    assert.deepEqual(args, ["--version"]);
    return output;
  });
  syncBuiltinESMExports();
  t.after(() => { cli.mock.restore(); syncBuiltinESMExports(); });
  checkNsh("custom-nsh");
  for (output of ["nsh 0.0.1", "nsh 999.0.0", `nsh ${version}-nightly`, `other ${version}`, ""]) {
    assert.throws(() => checkNsh("custom-nsh"), error => error.message.includes(`版本不匹配`) && error.message.includes(`NSH ${version}`));
  }
});

test("CI 读取锁定版本；缺少唯一版本时不能退回 latest", t => {
  const root = mkdtempSync(join(tmpdir(), "pideck-nsh-version-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "ext/pideck-core"), { recursive: true });
  for (const file of ["nsh-version.mjs", "package.mjs", "installer-languages.mjs", "updater.mjs", "local-updater.mjs"]) {
    copyFileSync(join(import.meta.dirname, file), join(root, "scripts", file));
  }
  writeFileSync(join(root, "nsh.json"), "{}");
  const lock = join(root, "ext/pideck-core/Cargo.lock");
  const entry = '[[package]]\r\nname = "nsh-core"\r\nversion = "1.2.3"\r\n';
  const run = (...args) => childProcess.spawnSync(process.execPath, args, {
    cwd: root, encoding: "utf8", env: { ...process.env, NSH_BIN: join(root, "missing-nsh") },
  });
  for (const invalid of ["", entry + entry]) {
    writeFileSync(lock, invalid);
    const result = run("scripts/nsh-version.mjs");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /唯一的 nsh-core/);
  }
  writeFileSync(lock, entry);
  assert.equal(run("scripts/nsh-version.mjs").stdout.trim(), "v1.2.3");
  for (const args of [["scripts/package.mjs", "--out", "dist"], ["scripts/local-updater.mjs", "base"]]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /missing-nsh.*NSH 1\.2\.3.*NSH_BIN/);
  }
  for (const dir of ["dist", ".nsh/package", ".nsh-update-feed/app"]) assert.equal(existsSync(join(root, dir)), false);
});
