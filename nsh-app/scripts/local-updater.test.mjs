import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { packageFileName } from "./updater.mjs";
import { replaceFeed, watchSources } from "./local-updater.mjs";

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
