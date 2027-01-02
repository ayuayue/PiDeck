import { expect, open, test } from "nsh/test";

test("分享图片小窗支持翻页、复制、点击图片或按 Esc 关闭", async () => {
  const app = await open("./testing/ImageLightboxPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.press("label:预览分享图片");
  await app.waitFor("label:点击图片关闭预览");
  expect(app.shows("保存图片")).toBe(true);
  expect(app.layout("label:点击图片关闭预览")!.width).toBeLessThan(520);
  await app.press("label:下一张图片");
  expect(app.texts()).toContain("2 / 2");
  expect(app.layout("复制图片")!.y).toBeLessThan(600);
  await app.press("复制图片");
  await app.press("label:上一张图片");
  await app.press("label:点击图片关闭预览");
  await app.waitUntil(() => !app.shows("分享图片预览"));
  await app.press("label:预览分享图片");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("分享图片预览"));
  await app.press("label:预览分享图片");
  await app.press("id:share-preview-backdrop", { position: { x: 40, y: 80 } });
  await app.waitUntil(() => !app.shows("分享图片预览"));
});

test("英文图片预览仅翻译无名图片的无障碍标签，保留原文件名", async () => {
  const app = await open("./testing/ImageLightboxPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.press("label:英文无名预览");
  await app.waitFor("label:Close image preview");
  expect(app.shows("label:Image preview")).toBe(true);
  await app.press("label:Next image");
  expect(app.shows("label:第二张图片.png")).toBe(true);
});

test("会话直接点开第二张后，大图随前后翻页、缩略图和方向键切换", async () => {
  const app = await open("./testing/ImageLightboxPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  const expectImage = (index: number) => {
    expect(app.texts()).toContain(`${index} / 2`);
    expect(app.shows(`label:图片 ${index}`)).toBe(true);
  };
  await app.press("label:查看图片 2");
  expectImage(2);
  await app.press("label:上一张图片");
  expectImage(1);
  await app.press("label:下一张图片");
  expectImage(2);
  await app.press("label:切换到第 1 张图片");
  expectImage(1);
  await app.keyboard.press("left");
  expectImage(2);
  await app.keyboard.press("right");
  expectImage(1);
});

test("多图回复不等待慢图，切换不重读已显示的图片，关闭后不被迟到的结果重开", async () => {
  const app = await open("./testing/ImageLightboxPreview.tsx", { width: 1040, height: 740, platform: "windows" });
  await app.press("label:多图回复");
  await app.waitFor("label:预览图片 图示 12");
  await app.press("label:预览图片 图示 12");
  expect(app.texts()).toContain("12 / 12");
  expect(app.shows("label:图示 12")).toBe(true);
  await app.press("label:切换到第 4 张图片");
  expect(app.shows("label:图示 4")).toBe(true);
  await app.press("label:切换到第 1 张图片");
  expect(app.texts()).toContain("1 / 12");
  expect(app.shows("label:图示 4")).toBe(false);
  await app.keyboard.press("right");
  await app.waitFor("无法加载图片");
  await app.keyboard.press("right");
  expect(app.shows("label:图示 3")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.texts("id:reads")).toEqual(["12"]);
  await app.keyboard.press("f6");
  await app.waitFor("label:预览图片 图示 1");
  expect(app.shows("label:关闭图片预览")).toBe(false);
});

for (const dark of [false, true]) {
  test(`图片工具栏避开原生标题栏且每个按钮独立工作（${dark ? "暗色" : "浅色"}）`, async () => {
    const app = await open("./testing/ImageLightboxPreview.tsx", { width: 1040, height: 640, platform: "windows" });
    await app.waitFor("label:打开预览");
    if (dark) await app.press("label:切换暗色");
    await app.press("label:打开预览");
    await app.waitFor("label:复制图片");
    for (const label of ["缩小图片", "放大图片", "重置缩放", "复制图片", "打开原图", "关闭图片预览"]) {
      expect(app.layout(`label:${label}`)!.y).toBeGreaterThanOrEqual(42);
    }
    await app.press("label:放大图片");
    expect(app.texts()).toContain("125%");
    await app.press("label:缩小图片");
    expect(app.texts()).toContain("100%");
    await app.press("label:缩小图片");
    expect(app.texts()).toContain("75%");
    await app.press("label:重置缩放");
    expect(app.texts()).toContain("100%");
    await app.press("label:下一张图片");
    expect(app.texts()).toContain("2 / 2");
    await app.press("label:复制图片");
    await app.press("label:打开原图");
    expect(app.window("main").state()?.minimized).toBe(false);
    expect(app.shows("label:关闭图片预览")).toBe(true);
    await app.press("label:关闭图片预览");
    expect(app.texts()).toContain("已复制图片到剪贴板");
    expect(app.texts()).toContain("打开了 第二张图片.png");
    await app.press("label:打开预览");
    expect(app.shows("label:保存图片")).toBe(true);
    expect(app.layout("label:保存图片")!.y).toBeGreaterThanOrEqual(42);
    await app.press("label:保存图片");
    await app.waitUntil(() => app.texts().includes("已保存图片"));
    expect(app.shows("label:关闭图片预览")).toBe(true);
    expect(app.window("main").state()?.minimized).toBe(false);
    await app.keyboard.press("escape");
    expect(app.shows("label:关闭图片预览")).toBe(false);
  });
}

test("取消保存不报成功，保存失败在预览中显示且可重试", async () => {
  const app = await open("./testing/ImageLightboxPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("label:模拟取消保存");
  await app.press("label:模拟取消保存");
  await app.press("label:打开预览");
  await app.press("label:保存图片");
  expect(app.texts()).not.toContain("已保存图片");
  expect(app.shows("label:关闭图片预览")).toBe(true);
  await app.keyboard.press("escape");
  await app.press("label:模拟保存失败");
  await app.press("label:打开预览");
  await app.press("label:保存图片");
  await app.waitUntil(() => app.texts().includes("保存图片失败：没有写入权限"));
  await app.press("label:保存图片");
  expect(app.shows("label:关闭图片预览")).toBe(true);
});
