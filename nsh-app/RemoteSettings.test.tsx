import { expect, open, test } from "nsh/test";

const online = "Tailscale 已登录且在线，18443 端口可用。首次连接可能需要管理员开启 HTTPS 证书并授权 Serve。";
const offline = "Tailscale 未登录或不在线。请打开桌面客户端，登录并连接后重试。";

async function settings() {
  const app = await open("./ui/RemotePreview.tsx", { width: 1440, height: 900, platform: "windows", colorScheme: "light" });
  await app.press("label:设置分类 远程连接");
  await app.waitFor("label:启用远程连接");
  return app;
}

test("远程连接：手机扫码下载沿用更新源并自动切换，不向电脑保存 APK", async () => {
  const app = await settings();
  await app.press("label:下载手机版");
  await app.waitFor("text:https://atomgit.com/ayuayue/PiDeck/releases/download/nsh-mobile-stable/PiDeckRemote.apk");
  expect(app.shows("label:安卓下载二维码")).toBe(true);
  expect(app.shows("label:配对二维码")).toBe(false);
  await app.press("label:选择下载源 GitHub");
  await app.waitFor("text:https://github.com/ayuayue/PiDeck/releases/download/nsh-mobile-stable/PiDeckRemote.apk");
  expect(app.texts()).toContain("当前下载源：GitHub");
  await app.press("label:已安装，继续连接");
  expect(app.shows("label:安卓下载二维码")).toBe(false);
  await app.press("label:启用远程连接");
  await app.waitFor("label:配对二维码");
  await app.press("label:下载手机版");
  await app.waitFor("label:安卓下载二维码");
  expect(app.shows("label:配对二维码")).toBe(false);
  await app.press("label:已安装，继续连接");
  await app.waitFor("label:配对二维码");
  expect(app.texts()).toContain("01234567");
});

test("远程连接：手机版未发布时不显示失效下载码，恢复后可重试", async () => {
  const app = await settings();
  await app.keyboard.press("mod+o");
  await app.press("label:下载手机版");
  await app.waitFor("未找到可用的安装包，请换源或稍后重试。");
  expect(app.shows("label:安卓下载二维码")).toBe(false);
  expect(app.texts()).toContain("AtomGit: HTTP 404\nCNB: HTTP 404\nGitHub: HTTP 404");
  await app.keyboard.press("mod+o");
  await app.press("label:重试");
  await app.waitFor("label:安卓下载二维码");
});

test("远程连接：手机版默认源不可达时按更新源顺序探测备用源", async () => {
  const app = await settings();
  await app.keyboard.press("mod+m");
  await app.press("label:下载手机版");
  await app.waitFor("text:https://api.cnb.cool/team/PiDeck/-/releases/download/nsh-mobile-stable/PiDeckRemote.apk");
  expect(app.texts().some(text => text.includes("当前下载源：CNB"))).toBe(true);
});

test("远程连接：首次使用按顺序引导，检测问题可重试，启用失败不自动切换网络", async () => {
  const app = await settings();
  await app.setViewport(1040, 640);
  const actions = ["下载 Tailscale", "打开登录页", "打开 DNS 设置", "检测 Tailscale", "启用远程连接"];
  const panel = app.layout("id:remote-settings")!;
  const guideColumn = app.layout("label:下载 Tailscale")!;
  let bottom = panel.y;
  for (const label of actions) {
    const box = app.layout(`label:${label}`)!;
    expect(box.clipped).toBe(false);
    expect(box.x).toBe(guideColumn.x);
    expect(box.width).toBe(guideColumn.width);
    expect(box.y >= bottom && box.x + box.width <= panel.x + panel.width).toBe(true);
    bottom = box.y + box.height;
  }
  expect(bottom <= panel.y + panel.height).toBe(true);
  expect(app.texts().some(t => t.includes("同一 Tailscale 网络"))).toBe(true);
  expect(app.texts().some(t => t.includes("MagicDNS") && t.includes("HTTPS 证书"))).toBe(true);
  expect(app.texts()).not.toContain(online);
  await app.keyboard.press("mod+o");
  await app.press("label:检测 Tailscale");
  await app.waitFor(offline);
  await app.wait(1100);
  expect(app.texts()).toContain(offline);
  expect(app.shows("label:配对二维码")).toBe(false);
  await app.press("label:启用远程连接");
  await app.waitFor("5. 未能启用远程连接");
  expect(app.texts()).toContain(offline);
  expect(app.shows("label:检测 Tailscale")).toBe(true);
  await app.press("label:局域网");
  expect(app.texts()).not.toContain(offline);
  expect(app.shows("label:打开 DNS 设置")).toBe(false);
  await app.press("label:Tailscale");
  await app.keyboard.press("mod+o");
  await app.press("label:检测 Tailscale");
  await app.waitFor(online);
  await app.wait(1100);
  expect(app.texts()).not.toContain(offline);
  expect(app.texts()).toContain(online);
  expect(app.enabled("label:启用远程连接")).toBe(true);
});

test("远程连接：离线时明确提示，恢复后不再报警，手动停用优先", async () => {
  const app = await settings();
  await app.press("label:启用远程连接");
  await app.waitFor("label:停用远程连接");
  await app.keyboard.press("mod+o");
  await app.waitFor("正在重连…");
  expect(app.texts().some(line => line.includes("访问已暂停"))).toBe(true);
  expect(app.enabled("label:停用远程连接")).toBe(true);
  await app.keyboard.press("mod+o");
  await app.waitFor("已启用");
  expect(app.shows("正在重连…")).toBe(false);
  await app.keyboard.press("mod+o");
  await app.waitFor("正在重连…");
  await app.press("label:停用远程连接");
  await app.waitFor("label:启用远程连接");
  await app.keyboard.press("mod+o");
  await app.wait(1200);
  expect(app.shows("未启用")).toBe(true);
  expect(app.shows("正在重连…")).toBe(false);
});

test("远程连接：默认 Tailscale，手动检测，刷新配对码，复制地址不带配对信息", async () => {
  const app = await settings();
  expect(app.texts().some(t => t.includes("证书透明度日志"))).toBe(true);
  expect(app.texts().some(t => t.includes("30 天"))).toBe(true);
  await app.press("label:检测 Tailscale");
  await app.waitFor(online);
  await app.press("label:启用远程连接");
  await app.waitFor("01234567");
  expect(app.texts()).not.toContain(online);
  expect(app.texts().some(t => t.includes("同一 Tailscale 网络"))).toBe(true);
  expect(app.texts().some(t => t.includes("扫码") && t.includes("8 位"))).toBe(true);
  expect(app.texts().some(t => t.includes("核对") && t.includes("6 位"))).toBe(true);
  await app.press("label:复制地址");
  expect(app.clipboard()).toBe("https://desk.example.test/");
  await app.press("label:复制配对码");
  await app.waitFor("label:已复制配对码");
  expect(app.clipboard()).toBe("01234567");
  await app.press("label:刷新配对码");
  await app.waitFor("67890123");
  await app.press("label:复制配对码");
  expect(app.clipboard()).toBe("67890123");
  expect(app.texts()).not.toContain("01234567");
  expect(app.texts().some(t => t.includes("扫码"))).toBe(false);
  await app.press("label:停用远程连接");
  await app.waitFor("label:启用远程连接");
  expect(app.texts()).not.toContain("67890123");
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
  await app.waitFor("047256");
  expect(app.texts().some(t => t.includes("可见项目的历史、文件和 Git") && t.includes("操作 Agent 和批准工具调用"))).toBe(true);
  await app.press("label:拒绝");
  await app.waitFor("暂无已配对设备");
  expect(app.texts()).not.toContain("047256");
  await app.press("label:刷新配对码");
  await app.keyboard.press("mod+p");
  await app.waitFor("047256");
  await app.press("label:允许");
  await app.waitFor("label:撤销 测试手机");
  expect(app.texts().some(t => t.includes("局域网 · 允许对话"))).toBe(true);
  await app.press("label:停用远程连接");
  await app.waitFor("暂无已配对设备");
});

test("远程连接：仅查看，Tailscale 授权保留，确认后撤销；切换分类终止轮询", async () => {
  const app = await settings();
  await app.press("label:启用远程连接");
  await app.keyboard.press("mod+p");
  await app.waitFor("047256");
  expect(app.texts().some(t => t.includes("不认识这台设备") && t.includes("拒绝"))).toBe(true);
  expect(app.texts().some(t => t.includes("扫码"))).toBe(false);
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

test("远程连接：诊断跟随模式和选定地址，重新进入时使用正在监听的地址", async () => {
  const app = await settings();
  await app.press("label:检测 Tailscale");
  await app.waitFor(online);
  await app.press("label:局域网");
  expect(app.texts()).not.toContain(online);
  await app.press("label:检测局域网");
  await app.waitFor("请选择本机地址");
  await app.press("label:10.0.0.3");
  expect(app.texts()).not.toContain("请选择本机地址");
  await app.press("label:检测局域网");
  await app.waitFor("已检测地址 10.0.0.3");
  expect(app.texts().some(t => t.includes("防火墙"))).toBe(true);
  await app.press("label:192.168.1.24");
  await app.wait(1100);
  expect(app.texts()).not.toContain("已检测地址 10.0.0.3");
  await app.press("label:启用远程连接");
  await app.waitFor("01234567");
  await app.press("label:设置分类 关于");
  await app.press("label:设置分类 远程连接");
  await app.waitFor("label:停用远程连接");
  await app.press("label:检测局域网");
  await app.waitFor("已检测地址 192.168.1.24");
});

test("远程连接：旧设备默认关闭附加权限，备注、上传和 Git 写入经确认才保存", async () => {
  const app = await settings();
  await app.press("label:启用远程连接");
  await app.keyboard.press("mod+p");
  await app.waitFor("047256");
  await app.press("label:允许");
  await app.waitFor("label:编辑 测试手机");
  expect(app.texts()).toContain("在线");
  expect(app.texts().some(t => t.includes("最近活动") && t.includes("授权至"))).toBe(true);
  await app.press("label:编辑 测试手机");
  const flags = ["label:文件上传", "label:Git 写入"];
  for (const label of ["编辑文件", "本地终端", "Git 同步"]) {
    expect(app.accessibility(`label:${label}`)?.checked).toBe("false");
  }
  const grants = () => flags.map(label => app.accessibility(label)?.checked);
  expect(grants()).toEqual(["false", "false"]);
  expect(app.texts().some(t => t.includes("通过 Agent 写文件") && t.includes("移动端的直接操作"))).toBe(true);
  await app.type("label:设备备注", "工作手机");
  await app.press(flags[0]);
  await app.wait(1100);
  expect(app.value("label:设备备注")).toBe("工作手机");
  expect(grants()).toEqual(["true", "false"]);
  await app.press("label:保存更改");
  expect(app.texts().some(t => t.includes("磁盘空间"))).toBe(true);
  await app.press("label:取消");
  await app.press("label:编辑 测试手机");
  expect(app.value("label:设备备注")).toBe("");
  expect(grants()).toEqual(["false", "false"]);
  await app.type("label:设备备注", "值班手机");
  await app.press(flags[1]);
  await app.press("label:保存更改");
  expect(app.texts().some(t => t.includes("仓库"))).toBe(true);
  await app.press("label:确认保存");
  await app.waitFor("值班手机");
  expect(app.texts()).toContain("测试手机");
  await app.press("label:编辑 测试手机");
  expect(grants()).toEqual(["false", "true"]);
  await app.press(flags[0]);
  expect(grants()).toEqual(["true", "true"]);
  await app.press("label:只读");
  expect(flags.map(label => app.enabled(label))).toEqual([false, false]);
  expect(grants()).toEqual(["false", "false"]);
  await app.press("label:保存更改");
  await app.press("label:确认保存");
  await app.waitFor("label:编辑 测试手机");
  await app.press("label:编辑 测试手机");
  expect(app.value("label:设备备注")).toBe("值班手机");
  expect(app.enabled(flags[0])).toBe(false);
  await app.press("label:允许对话");
  expect(grants()).toEqual(["false", "false"]);
  await app.clear("label:设备备注");
  await app.press("label:保存更改");
  await app.press(flags[0]);
  expect(app.shows("label:确认保存")).toBe(false);
  await app.press("label:保存更改");
  await app.press("label:确认保存");
  await app.waitFor("label:编辑 测试手机");
  expect(app.texts()).not.toContain("值班手机");
  await app.press("label:编辑 测试手机");
  expect(grants()).toEqual(["true", "false"]);
});

test("远程连接：编辑、终端和 Git 同步独立确认，窄屏可操作，只读清空全部授权", async () => {
  const app = await settings();
  await app.setViewport(1040, 640);
  await app.keyboard.press("mod+l");
  await app.waitFor("离线");
  const edit = "label:编辑 " + "测试手机 · ".repeat(30);
  const flags = ["label:文件上传", "label:Git 写入", "label:编辑文件", "label:本地终端", "label:Git 同步"];
  const [, , fileEdit, terminal, gitSync] = flags;
  const grants = () => flags.map(label => app.accessibility(label)?.checked);
  const off = flags.map(() => "false");
  async function confirm() {
    await app.press("label:确认保存");
    await app.waitFor(edit);
  }
  await app.press(edit);
  await app.press("label:允许对话");
  await app.press(fileEdit);
  await app.scroll("id:remote-settings", 2000);
  await app.press("label:保存更改");
  expect(app.texts().some(t => t.includes("已有文件"))).toBe(true);
  await app.press(gitSync);
  expect(app.shows("label:确认保存")).toBe(false);
  await app.press("label:保存更改");
  expect(app.texts().some(t => t.includes("快进拉取") && t.includes("推送") && t.includes("上游分支"))).toBe(true);
  await confirm();
  expect(app.texts().some(t => t.includes("编辑文件") && t.includes("Git 同步") && !t.includes("Git 写入"))).toBe(true);
  await app.press(edit);
  expect(grants()).toEqual(["false", "false", "true", "false", "true"]);
  await app.press(terminal);
  await app.scroll("id:remote-settings", 2000);
  await app.press("label:保存更改");
  expect(app.texts().some(t => t.includes("执行任意命令"))).toBe(true);
  expect(app.texts().some(t => t.includes("高风险") && t.includes("Shell") && t.includes("项目范围"))).toBe(true);
  await app.press("label:取消");
  await app.press(edit);
  expect(grants()).toEqual(["false", "false", "true", "false", "true"]);
  for (const label of flags) await app.press(label);
  await app.scroll("id:remote-settings", 2000);
  await app.press("label:保存更改");
  await confirm();
  await app.press(edit);
  expect(grants()).toEqual(["true", "true", "false", "true", "false"]);
  await app.press(terminal);
  expect(app.texts().some(t => t.includes("结束") && t.includes("终端会话") && !t.includes("高风险"))).toBe(true);
  for (const label of [fileEdit, terminal, gitSync]) await app.press(label);
  expect(grants()).toEqual(flags.map(() => "true"));
  await app.scroll("id:remote-settings", 2000);
  await app.press("label:保存更改");
  const panel = app.layout("id:remote-settings")!;
  for (const label of [...flags, "label:确认保存"]) {
    const box = app.layout(label)!;
    expect(box.x >= panel.x && box.x + box.width <= panel.x + panel.width).toBe(true);
    expect(box.y >= panel.y && box.y + box.height <= panel.y + panel.height).toBe(true);
  }
  await app.press("label:只读");
  expect(app.shows("label:确认保存")).toBe(false);
  expect(flags.every(label => !app.enabled(label))).toBe(true);
  expect(grants()).toEqual(off);
  expect(app.texts().some(t => t.includes("结束") && t.includes("终端会话"))).toBe(true);
  await app.press("label:保存更改");
  await confirm();
  await app.press(edit);
  await app.press("label:允许对话");
  expect(grants()).toEqual(off);
});

test("远程连接：离线设备的备注允许留空，按 Unicode 字符计数，拒绝控制字符", async () => {
  const app = await settings();
  await app.keyboard.press("mod+l");
  await app.waitFor("离线");
  const edit = "label:编辑 " + "测试手机 · ".repeat(30);
  await app.press(edit);
  const note = "label:设备备注";
  const save = "label:保存更改";
  expect(app.enabled(save)).toBe(true);
  await app.type(note, "𠮷".repeat(64));
  expect(app.enabled(save)).toBe(true);
  await app.type(note, "字");
  expect(app.enabled(save)).toBe(false);
  await app.press("label:取消");
  await app.press(edit);
  await app.type(note, "甲\u0085乙");
  expect(app.enabled(save)).toBe(false);
  expect(app.texts().some(t => t.includes("不能包含控制字符"))).toBe(true);
});

test("远程连接：过期后隐藏二维码、配对码和授权按钮", async () => {
  const app = await settings();
  await app.press("label:启用远程连接");
  await app.waitFor("01234567");
  await app.keyboard.press("mod+e");
  await app.waitFor("配对码已失效，请刷新。");
  expect(app.texts()).not.toContain("01234567");
  expect(app.shows("label:配对二维码")).toBe(false);
  expect(app.shows("label:复制配对码")).toBe(false);
  await app.press("label:刷新配对码");
  await app.keyboard.press("mod+p");
  await app.waitFor("047256");
  await app.keyboard.press("mod+e");
  await app.waitFor("配对码已失效，请刷新。");
  expect(app.shows("label:允许")).toBe(false);
});
