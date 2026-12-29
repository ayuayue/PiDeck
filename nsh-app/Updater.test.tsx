import { expect, open, test } from "nsh/test";
import { DARK, LIGHT } from "./ui/theme";

test("native NSH updater supports custom local feed, delta hot-update package and shell update fallback", async () => {
  const app = await open("./testing/NativeUpdaterPreview.tsx", {
    width: 1120,
    height: 780,
    platform: "windows",
    colorScheme: "light",
    clock: {},
  });

  await app.waitUntil(() => app.texts().includes("在线更新"), { timeout: 4000 });
  expect(app.texts().some((text) => /nsh/i.test(text))).toBe(false);
  expect(app.texts().some((t) => t.includes("热更包已激活"))).toBe(true);

  await app.press("label:设置分类 关于");
  await app.waitUntil(() => app.texts().includes("版本 0.1.0"), { timeout: 4000 });
  expect(app.texts().some((text) => /nsh/i.test(text))).toBe(false);
  await app.press("label:设置分类 软件更新");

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

  // 无运行中会话时直接重启
  await app.press("label:立即重启并应用更新");
  await app.waitUntil(() => app.texts().some((t) => t.includes("pkgRestart=1")), { timeout: 4000 });
  expect(app.texts().some((t) => t.includes("正在切换到代码热更新"))).toBe(true);
  const clock = app.clock;
  if (!clock) throw new Error("更新器测试需要手动时钟");
  await clock.fastForward(10_100);
  expect(app.texts().some((t) => t.includes("手动退出并重新打开"))).toBe(true);
  expect(app.texts().some((t) => t.includes("正在切换到代码热更新"))).toBe(false);

  // 有运行中会话时先确认，取消不重启，确认后才重启
  await app.press("label:关闭设置");
  await app.waitUntil(() => app.shows("label:模拟两个运行中的会话"), { timeout: 4000 });
  await app.press("label:模拟两个运行中的会话");
  for (const palette of [LIGHT, DARK]) {
    if (palette === DARK) {
      await app.press("label:关闭设置");
      await app.press("label:切换暗色");
    }
    await app.press("label:打开设置");
    await app.waitUntil(() => app.shows("label:立即重启并应用更新"), { timeout: 4000 });
    await app.press("label:立即重启并应用更新");
    await app.waitUntil(() => app.shows("label:确认停止会话并重启"), { timeout: 4000 });
    expect(app.texts().some((t) => t.includes("有 2 个会话正在运行"))).toBe(true);
    expect(app.spanStyle("text:有 2 个会话正在运行").color).toBe(palette.inkStrong + "ff");
    for (const [width, height] of [[1040, 640], [1440, 900], [1120, 780]]) {
      await app.setViewport(width, height);
      const title = app.layout("有 2 个会话正在运行")!;
      const confirm = app.layout("label:确认停止会话并重启")!;
      // Dialog 的可访问节点覆盖整个窗口；用卡片内容的对称内边距检查实际位置。
      expect(Math.abs(title.x + title.width / 2 - width / 2)).toBeLessThanOrEqual(1);
      expect(Math.abs((title.y + confirm.y + confirm.height) / 2 - height / 2)).toBeLessThanOrEqual(1);
      expect(title.x).toBeGreaterThan(0);
      expect(title.y).toBeGreaterThan(0);
      expect(title.clipped).toBe(false);
      expect(confirm.clipped).toBe(false);
    }
    expect(app.texts().some((t) => t.includes("pkgRestart=1"))).toBe(true);
    await app.press("label:取消重启");
    await app.waitUntil(() => !app.shows("label:确认停止会话并重启"), { timeout: 4000 });
  }
  await app.press("label:立即重启并应用更新");
  await app.press("label:确认停止会话并重启");
  await app.waitUntil(() => app.texts().some((t) => t.includes("pkgRestart=2")), { timeout: 4000 });
  await clock.fastForward(10_100);
  expect(app.texts().some((t) => t.includes("手动退出并重新打开"))).toBe(false);

  // 切换为外壳更新场景（先关弹窗再切场景，验证 checkForPackage 返回 null → 自动降级 checkForUpdate）
  await app.press("label:关闭设置");
  await app.waitUntil(() => !app.shows("label:关闭设置"), { timeout: 4000 });
  await app.press("label:切换外壳更新场景");
  await app.waitUntil(() => app.shows("label:检测更新"), { timeout: 4000 });
  await app.press("label:检测更新");
  await app.waitUntil(() => app.texts().includes("主程序更新"), { timeout: 4000 });
  expect(app.texts().some((t) => t.includes("升级 pideck-core 原生引擎"))).toBe(true);

  await app.press("label:下载更新");
  await app.waitUntil(() => app.shows("label:退出时安装更新"), { timeout: 4000 });
  await app.press("label:退出时安装更新");
  await app.waitUntil(() => app.texts().some((t) => t.includes("shellQuit=1")), { timeout: 4000 });
});
