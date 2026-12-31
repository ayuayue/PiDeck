import { expect } from "nsh/test";
import { e2eTest, type PideckDriver } from "./testing/e2e";

const entry = "本机 Agent API / MCP";
const field = "label:Agent 名称";
const history = "读取会话正文";
const tools = "包含工具输出";
const summaryOnly = "授权范围：仅摘要";
const withMessages = "授权范围：摘要和会话正文";
const withTools = "授权范围：摘要、会话正文和工具输出";

async function startService(d: PideckDriver) {
  await d.openSettings();
  await d.tap("设置分类 MCP 与扩展");
  await d.tap(entry);
  await d.tap("启动服务");
  await d.waitLabel(history);
}

function expectAccess(d: PideckDriver, readHistory: boolean, includeToolOutput: boolean) {
  expect(d.app.accessibility(`label:${history}`)?.checked).toBe(String(readHistory));
  expect(d.app.accessibility(`label:${tools}`)?.checked).toBe(String(includeToolOutput));
  expect(d.app.enabled(`label:${tools}`)).toBe(readHistory);
}

e2eTest("本机 Agent API · 只读地址、项目范围、一次性令牌、撤销与停止", async d => {
  await d.app.setViewport(1040, 640);
  await startService(d);
  expectAccess(d, false, false);
  d.expectText(summaryOnly);
  d.expectIncludes("可能含有密钥等敏感信息");
  await d.tap("复制 API 地址");
  expect(d.clipboard()).toBe("http://127.0.0.1:41001/api/v1");
  await d.tap("复制 MCP 地址");
  expect(d.clipboard()).toBe("http://127.0.0.1:41001/mcp");
  expect(d.app.shows("label:选择项目 Chat")).toBe(false);
  await d.app.type(field, "  Reader  ");
  await d.tap("创建授权");
  d.expectNoText("复制令牌");
  await d.tap("选择项目 Alpha");
  await d.tap("选择项目 Beta");
  await d.tap("创建授权");
  await d.waitText("Alpha, Beta");
  d.expectText(summaryOnly);
  await d.tap("复制令牌");
  expect(d.clipboard()).toBe("preview-only-grant-1");
  await d.tap("返回已配置");
  await d.tap(entry);
  await d.waitLabel("撤销授权 Reader");
  d.expectNoText("preview-only-grant-1");
  d.expectNoText("复制令牌");
  await d.tap("撤销授权 Reader");
  await d.waitNoLabel("撤销授权 Reader");
  await d.app.type(field, "Other");
  await d.tap("选择项目 Beta");
  await d.tap("创建授权");
  await d.waitText("preview-only-grant-2");
  await d.tap("停止服务");
  await d.waitLabel("启动服务");
  d.expectNoText("preview-only-grant-2");
  await d.tap("启动服务");
  await d.waitText("http://127.0.0.1:41002/mcp");
  await d.waitNoLabel("撤销授权 Other");
});

e2eTest("本机 Agent API · 关闭正文清空工具输出，重新开启只授权正文", async d => {
  await startService(d);
  await d.app.type(field, "History");
  await d.tap("选择项目 Alpha");
  await d.tap(history);
  expectAccess(d, true, false);
  await d.tap(tools);
  d.expectText(withTools);
  await d.tap(history);
  expectAccess(d, false, false);
  d.expectText(summaryOnly);
  await d.tap(history);
  expectAccess(d, true, false);
  await d.tap("创建授权");
  await d.waitLabel("撤销授权 History");
  d.expectText(withMessages);
  await d.tap("返回已配置");
  await d.tap(entry);
  await d.waitLabel("撤销授权 History");
  d.expectText(withMessages);
  d.expectText(summaryOnly);
  d.expectNoText(withTools);
});

e2eTest("本机 Agent API · 名称边界、切换范围、授权失败保留表单及主动隐藏令牌", async d => {
  await startService(d);
  await d.tap("选择项目 Alpha");
  await d.tap("选择项目 Beta");
  await d.tap("选择项目 Beta");
  await d.app.type(field, "   ");
  await d.tap("创建授权");
  d.expectNoText("复制令牌");
  await d.app.clear(field);
  await d.app.type(field, "x".repeat(65));
  await d.waitText("Agent 名称不能超过 64 个字符。");
  await d.tap("创建授权");
  d.expectNoText("复制令牌");
  await d.app.clear(field);
  await d.app.type(field, "fixture-error");
  await d.tap(history);
  await d.tap(tools);
  await d.tap("创建授权");
  await d.waitText("测试：授权失败，请重试");
  const retry = d.app.layout("label:创建授权")!;
  const panel = d.app.layout("id:agent-api-settings")!;
  expect(retry.y + retry.height <= panel.y + panel.height).toBe(true);
  expect(d.app.value(field)).toBe("fixture-error");
  expectAccess(d, true, true);
  d.expectText(withTools);
  await d.app.clear(field);
  const name = "文".repeat(64);
  await d.app.paste(field, { text: name });
  await d.tap("创建授权");
  await d.waitLabel(`撤销授权 ${name}`);
  d.expectText(withTools);
  await d.tap("隐藏令牌");
  await d.waitNoLabel("复制令牌");
  expect(d.app.value(field)).toBe("");
  expectAccess(d, false, false);
  d.expectText(summaryOnly);
  d.expectText(withTools);
  d.expectNoText("测试：授权失败，请重试");
  d.expectNoText("Alpha, Beta");
  await d.waitText("选择本机项目（已选 0，最多 100 个）");
}, { width: 1040, height: 640 });
