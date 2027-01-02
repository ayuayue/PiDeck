import { expect, test } from "nsh/test";
import { buildServer, presets } from "./ui/mcpPresets";
import { e2eTest } from "./testing/e2e";
import { directPackage, marketPage, searchPiMarket } from "./ui/piMarket";

test("Pi 包 · 仅展示 pi-package，限制直接来源与外链", () => {
  const pkg = { name: "@demo/test", keywords: ["pi-package"], description: "<b>Test</b>", links: { repository: "git+https://github.com/demo/test.git" } };
  const results = marketPage({ total: 4, objects: [
    { package: pkg, downloads: { monthly: 123 } },
    { package: { ...pkg, keywords: ["pi"] } },
    { package: { ...pkg, name: "--help" } },
    { package: { ...pkg, name: "pi-example", links: { repository: "file:///local" } } },
  ] });
  expect(results.length).toBe(2);
  expect(results[0].downloads).toBe(123);
  expect(results[0].repo).toBe("https://github.com/demo/test");
  expect(results[0].description).toBe("Test");
  expect(results[1].repo).toBe(undefined);
  expect(directPackage("https://github.com/demo/test.git")?.source).toBe("git:github.com/demo/test");
  expect(directPackage("@demo/test@1.0.0")?.source).toBe("npm:@demo/test@1.0.0");
  expect(directPackage("npm:../bad")).toBe(undefined);
});

test("Pi 包 · npm 第二页失败时保留首屏，下次打开重新请求完整列表", async () => {
  let calls = 0;
  const get = async (url: string) => {
    calls++;
    const name = url.endsWith("&from=250") ? "second" : "first";
    if (calls === 2) throw new Error("TLS");
    return { status: 200, text: JSON.stringify({ total: 251, objects: [{ package: { name, keywords: ["pi-package"] } }] }) };
  };
  const partial = await searchPiMarket(get, "", true);
  expect(partial.packages.map(pkg => pkg.name)).toEqual(["first"]);
  expect(!!partial.warning).toBe(true);
  const complete = await searchPiMarket(get, "");
  expect(complete.packages.map(pkg => pkg.name)).toEqual(["first", "second"]);
  expect(complete.warning).toBe("");
  await searchPiMarket(get, "");
  expect(calls).toBe(4);
});

e2eTest("设置 · Pi 包发现、搜索、安装确认、禁用、更新和卸载", async d => {
  await d.openSettings();
  await d.tap("设置分类 MCP 与扩展");
  await d.tap("Pi 扩展");
  await d.tap("发现 Pi 包");
  await d.waitText("已安装");
  await d.app.paste("label:搜索 Pi 包", { text: "adapter" });
  await d.tap("搜索");
  await d.waitText("发现 Pi 包 · 1");
  await d.waitNoLabel("安装 pi-web-access");
  await d.tap("安装 pi-mcp-adapter");
  await d.tap("取消");
  await d.tap("安装 pi-mcp-adapter");
  await d.tap("确认安装");
  await d.waitNoLabel("安装 pi-mcp-adapter");
  await d.tap("返回已配置");
  await d.tap("发现 Pi 包");
  await d.app.paste("label:搜索 Pi 包", { text: "不存在的 pi 包" });
  await d.tap("搜索");
  await d.waitText("没有找到 Pi 包。可换关键词搜索，或用 npm:包名 直接安装。");
  await d.app.clear("label:搜索 Pi 包");
  await d.app.type("label:搜索 Pi 包", "network-error");
  await d.tap("搜索");
  await d.waitText("TLS 握手失败，请检查协议及代理设置");
  await d.waitNoText("没有找到 Pi 包");
  await d.tap("返回已配置");
  await d.tap("切换 npm:pi-mcp-adapter");
  await d.waitText("已禁用");
  await d.tap("更新 npm:pi-tools");
  await d.tap("确认更新");
  await d.waitIncludes("v1.1.0");
  await d.tap("卸载 npm:pi-mcp-adapter");
  await d.tap("确认卸载");
  await d.waitNoLabel("卸载 npm:pi-mcp-adapter");
});

e2eTest("设置 · 内置 MCP 服务按需添加，保留已有配置", async d => {
  await d.openSettings();
  await d.tap("设置分类 MCP 与扩展");
  await d.tap("内置服务");
  await d.waitText("12306 购票查询");
  await d.waitText("25 项");
  await d.tap("添加 Context7");
  await d.waitNoLabel("添加 Context7");
  await d.waitText("已添加，重启 Agent 后生效");
  await d.app.paste("label:搜索内置服务", { text: "测试网页" });
  await d.waitNoLabel("添加 Exa Search");
  await d.waitText("1 项");
  await d.tap("添加 Playwright");
  await d.tap("返回已配置");
  await d.waitLabel("切换 browser");
  await d.tap("编辑 playwright");
  await d.waitLabel("资源内容");
  const server = JSON.parse(d.app.value("label:资源内容") ?? "{}");
  expect(server.command).toBe("npx");
  expect(server.args).toEqual(["-y", "@playwright/mcp@latest"]);
  await d.tap("取消");
  await d.tap("编辑 context7");
  await d.waitLabel("资源内容");
  expect(JSON.parse(d.app.value("label:资源内容") ?? "{}").url).toBe("https://mcp.context7.com/mcp");
  await d.tap("取消");
  await d.tap("移除 context7");
  await d.tap("确认移除");
  await d.tap("内置服务");
  await d.waitLabel("添加 Context7");
  await d.waitNoLabel("添加 Playwright");
  await d.waitText("已配置同名服务");
});

test("内置 MCP 凭证映射和必填校验", () => {
  const server = (id: string, ...values: string[]) => buildServer(presets.find(s => s.id === id)!, values);
  expect(new Set(presets.map(s => s.id.replace(/-/g, "_"))).size).toBe(25);
  expect(server("github", "fixture").headers).toEqual({ Authorization: "Bearer fixture" });
  expect(server("tencent-docs", "fixture").headers).toEqual({ Authorization: "fixture" });
  expect(server("exa", "fixture").headers).toEqual({ "x-api-key": "fixture" });
  expect(server("amap-maps", "a&b").url).toBe("https://mcp.amap.com/mcp?key=a%26b");
  expect(server("dingtalk-mcp", "a", "b").env).toEqual({ DINGTALK_Client_ID: "a", DINGTALK_Client_Secret: "b" });
  expect(server("lark-mcp", "a", "b").args?.slice(-4)).toEqual(["-a", "a", "-s", "b"]);
  for (const input of ["", "!fixture", "a\nb"]) {
    let rejected = false;
    try { server("github", input); } catch { rejected = true; }
    expect(rejected).toBe(true);
  }
});

e2eTest("设置 · 技能删除确认与 skills.sh 安装流程", async d => {
  await d.openSettings();
  await d.tap("设置分类 MCP 与扩展");
  await d.tap("技能");
  await d.waitIncludes("软链接技能");
  await d.waitIncludes("通用 Agent 技能");
  await d.waitNoLabel("编辑 linked-review");
  await d.waitNoLabel("删除 linked-review");
  await d.waitNoLabel("移除 shared-writing");
  await d.app.screenshot(".nsh/pi-skills-list.png");
  await d.tap("删除 code-review");
  await d.tap("取消");
  await d.tap("删除 code-review");
  await d.tap("确认删除");
  await d.waitNoLabel("删除 code-review");
  await d.tap("搜索 skills.sh");
  await d.app.paste("label:搜索 skills.sh 技能", { text: "no-results" });
  await d.tap("搜索");
  await d.waitText("未找到匹配的技能，试试其他关键词。");
  await d.app.clear("label:搜索 skills.sh 技能");
  await d.app.paste("label:搜索 skills.sh 技能", { text: "network-error" });
  await d.tap("搜索");
  await d.waitText("技能仓库搜索失败，请检查网络或代理设置");
  await d.app.clear("label:搜索 skills.sh 技能");
  await d.app.paste("label:搜索 skills.sh 技能", { text: "demo" });
  await d.tap("搜索");
  await d.waitText("不支持直接安装");
  await d.waitNoLabel("安装 remote-review");
  await d.tap("安装 demo");
  await d.app.screenshot(".nsh/pi-skills-hub.png");
  await d.tap("取消");
  await d.tap("安装 demo");
  await d.tap("确认安装");
  await d.waitText("已安装 demo，重启 Agent 后生效。");
  await d.waitText("demo");
  await d.closeSettings();
});

e2eTest("设置 · MCP 分类筛选、凭证保存与 OAuth 提示", async d => {
  await d.openSettings();
  await d.tap("设置分类 MCP 与扩展");
  await d.tap("内置服务");
  await d.tap("服务分类 协作");
  await d.tap("配置 飞书 (Lark)");
  await d.app.paste("label:飞书 App ID", { text: "demo" });
  await d.tap("保存并添加");
  await d.waitLabel("飞书 App Secret");
  await d.app.paste("label:飞书 App Secret", { text: "fixture" });
  await d.tap("保存并添加");
  await d.waitText("已添加，重启 Agent 后生效");
  await d.tap("配置 Notion");
  await d.waitIncludes("pi mcp login notion");
  await d.tap("取消");
  await d.tap("返回已配置");
  await d.tap("编辑 lark-mcp");
  await d.waitLabel("资源内容");
  expect(JSON.parse(d.app.value("label:资源内容") ?? "{}").args.slice(-4)).toEqual(["-a", "demo", "-s", "fixture"]);
});

e2eTest("设置 · MCP 与扩展：禁用、移除确认、扩展来源、技能与模板", async d => {
  await d.openSettings();
  await d.tap("设置分类 MCP 与扩展");
  await d.tap("切换 browser");
  await d.tap("刷新 Pi 资源");
  const nextRow = d.app.layout("label:切换 local-files")!;
  await d.tap("移除 docs");
  const warning = d.app.layout("text:确认从用户配置中移除？")!;
  const cancel = d.app.layout("label:取消")!;
  const confirm = d.app.layout("label:确认移除")!;
  expect(warning.clipped).toBe(false);
  expect(warning.x + warning.width).toBeLessThanOrEqual(cancel.x);
  expect(confirm.clipped).toBe(false);
  expect(confirm.y + confirm.height).toBeLessThanOrEqual(nextRow.y);
  await d.tap("取消");
  expect(d.app.layout("label:切换 local-files")!.y).toBe(nextRow.y);
  await d.tap("移除 docs");
  await d.tap("确认移除");
  await d.waitNoLabel("移除 docs");
  await d.tap("Pi 扩展");
  await d.waitText("npm:pi-tools");
  await d.tap("技能");
  await d.tap("切换 code-review");
  await d.waitText("已禁用");
  await d.tap("提示词");
  await d.tap("新建提示词");
  await d.app.paste("label:命令名称", { text: "audit" });
  await d.app.paste("label:资源内容", { text: "检查 $ARGUMENTS" });
  await d.tap("保存");
  await d.waitText("/audit");
  await d.tap("编辑 audit");
  await d.waitLabel("资源内容");
  if (d.app.value("label:资源内容") !== "检查 $ARGUMENTS") throw new Error("重新打开的提示词内容不一致");
  await d.tap("取消");
  await d.closeSettings();
}, { width: 1040, height: 640 });
