import { expect, open, test } from "nsh/test";

async function settings() {
  const app = await open("./ui/RemotePreview.tsx", { width: 1440, height: 900, platform: "windows", colorScheme: "light" });
  await app.press("label:设置分类 远程连接");
  await app.waitFor("label:启用远程连接");
  return app;
}

test("远程连接：默认 Tailscale，手动检测，刷新配对码，复制地址不带配对信息", async () => {
  const app = await settings();
  expect(app.texts().some(t => t.includes("证书透明度日志"))).toBe(true);
  expect(app.texts().some(t => t.includes("30 天"))).toBe(true);
  await app.press("label:检测 Tailscale");
  await app.waitFor("已登录，HTTPS 可用");
  await app.press("label:启用远程连接");
  await app.waitFor("012345");
  await app.press("label:复制地址");
  expect(app.clipboard()).toBe("https://desk.example.test/");
  await app.press("label:刷新配对码");
  await app.waitFor("678901");
  expect(app.texts()).not.toContain("012345");
  await app.press("label:停用远程连接");
  await app.waitFor("label:启用远程连接");
  expect(app.texts()).not.toContain("678901");
});

test("远程连接：显式选择局域网私网地址，拒绝和允许，停用后局域网授权失效", async () => {
  const app = await settings();
  await app.press("label:局域网");
  expect(app.texts().some(t => t.includes("HTTP 明文"))).toBe(true);
  expect(app.texts().some(t => t.includes("1 小时") && t.includes("停用后立即失效"))).toBe(true);
  expect(app.texts()).not.toContain("0.0.0.0");
  await app.press("label:10.0.0.3");
  await app.press("label:启用远程连接");
  await app.waitFor("所选地址不可用");
  await app.press("label:192.168.1.24");
  await app.press("label:启用远程连接");
  await app.waitFor("text:http://192.168.1.24:8090/");
  await app.keyboard.press("mod+p");
  await app.waitFor("0472");
  expect(app.texts().some(t => t.includes("可见项目的历史、文件和 Git") && t.includes("操作 Agent 和批准工具调用"))).toBe(true);
  await app.press("label:拒绝");
  await app.waitFor("暂无已配对设备");
  expect(app.texts()).not.toContain("0472");
  await app.press("label:刷新配对码");
  await app.keyboard.press("mod+p");
  await app.waitFor("0472");
  await app.press("label:允许");
  await app.waitFor("label:撤销 测试手机");
  expect(app.texts().some(t => t.includes("可操作"))).toBe(true);
  await app.press("label:停用远程连接");
  await app.waitFor("暂无已配对设备");
});

test("远程连接：仅查看，Tailscale 授权保留，确认后撤销；切换分类终止轮询", async () => {
  const app = await settings();
  await app.press("label:启用远程连接");
  await app.keyboard.press("mod+p");
  await app.waitFor("0472");
  await app.press("label:仅查看");
  await app.waitFor("label:撤销 测试手机");
  await app.press("label:停用远程连接");
  await app.waitFor("label:启用远程连接");
  expect(app.texts().some(t => t.includes("仅查看") && t.includes("Tailscale"))).toBe(true);
  await app.press("label:撤销 测试手机");
  await app.press("label:确认撤销 测试手机");
  await app.waitFor("暂无已配对设备");
  await app.press("label:设置分类 关于");
  await app.press("label:关闭设置");
  await app.waitFor("label:打开设置");
  const snapshot = app.texts();
  await app.wait(2300);
  expect(app.texts()).toEqual(snapshot);
});

test("远程连接：过期后隐藏二维码、配对码和授权按钮", async () => {
  const app = await settings();
  await app.press("label:启用远程连接");
  await app.waitFor("012345");
  await app.keyboard.press("mod+e");
  await app.waitFor("配对码已失效，请刷新。");
  expect(app.texts()).not.toContain("012345");
  expect(app.shows("label:配对二维码")).toBe(false);
  await app.press("label:刷新配对码");
  await app.keyboard.press("mod+p");
  await app.waitFor("0472");
  await app.keyboard.press("mod+e");
  await app.waitFor("配对码已失效，请刷新。");
  expect(app.shows("label:允许")).toBe(false);
});
