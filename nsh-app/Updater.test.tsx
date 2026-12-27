import { expect, open, test } from "nsh/test";

test("native NSH updater supports custom local feed, delta hot-update package and shell update fallback", async () => {
  const app = await open("./testing/NativeUpdaterPreview.tsx", {
    width: 1120,
    height: 780,
    platform: "windows",
    colorScheme: "light",
  });

  await app.waitUntil(() => app.texts().includes("NSH 热更新"), { timeout: 4000 });
  expect(app.texts().some((t) => t.includes("热更包已激活"))).toBe(true);

  // 点击快捷按钮填入本机 4173 更新源
  await app.press("label:使用本机测试更新源");
  await app.waitUntil(() => app.texts().some((t) => t.includes("http://127.0.0.1:4173/latest.json")), { timeout: 4000 });

  // 检测代码热更新（.nshpkg）
  await app.press("label:检测更新");
  await app.waitUntil(() => app.texts().includes("代码热更新"), { timeout: 4000 });
  expect(app.texts().some((t) => t.includes("url=http://127.0.0.1:4173/latest.json"))).toBe(true);
  expect(app.texts().some((t) => t.includes("支持 .nshpatch 二进制增量补丁"))).toBe(true);

  // 下载增量补丁（2.0 KB vs 15.0 MB 完整包）→ 展示节省比例
  await app.press("label:下载更新");
  await app.waitUntil(() => app.shows("label:立即重启并应用更新"), { timeout: 4000 });
  expect(app.texts().some((t) => t.includes("增量补丁生效") && t.includes("节省 100%"))).toBe(true);

  // 触发立即重启生效 → 调用 restartToPackage
  await app.press("label:立即重启并应用更新");
  await app.waitUntil(() => app.texts().some((t) => t.includes("pkgRestart=1")), { timeout: 4000 });

  // 切换为外壳更新场景（先关弹窗再切场景，验证 checkForPackage 返回 null → 自动降级 checkForUpdate）
  await app.press("label:关闭设置");
  await app.waitUntil(() => !app.shows("label:关闭设置"), { timeout: 4000 });
  await app.press("label:切换外壳更新场景");
  await app.waitUntil(() => app.shows("label:检测更新"), { timeout: 4000 });
  await app.press("label:检测更新");
  await app.waitUntil(() => app.texts().includes("外壳整包更新"), { timeout: 4000 });
  expect(app.texts().some((t) => t.includes("升级 pideck-core 原生引擎"))).toBe(true);

  await app.press("label:下载更新");
  await app.waitUntil(() => app.shows("label:退出时安装更新"), { timeout: 4000 });
  await app.press("label:退出时安装更新");
  await app.waitUntil(() => app.texts().some((t) => t.includes("shellQuit=1")), { timeout: 4000 });
});
