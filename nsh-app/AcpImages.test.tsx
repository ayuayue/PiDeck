import { expect, open, test } from "nsh/test";

const png = new URL("./assets/pideck-app-icon.png", import.meta.url).href;

for (const text of ["帮我看这张截图", ""]) {
  test(`ACP 输入框粘贴截图后可${text ? "图文" : "纯图"}发送`, async () => {
    const app = await open("./testing/AcpImagesPreview.tsx", { width: 640, height: 450, platform: "windows" });
    if (text) await app.type("id:composer-input", text);
    await app.paste("id:composer-input", { files: [png] });
    await app.waitFor("label:查看图片 1");
    expect(app.texts("id:notice").join("")).toBe("");
    await app.press("label:发送消息");
    await app.waitUntil(() => app.texts("id:sent").join("") === `acp:42:1:${text}`);
    expect(app.value("id:composer-input")).toBe("");
    expect(app.shows("label:查看图片 1")).toBe(false);
  });
}
