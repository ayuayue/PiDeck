import { expect, open, test } from "nsh/test";
import { eligibleRoutingModels, routeBaseUrl } from "./ui/routingGatewayApi";
import type { ModelConfigProvider } from "./ui/api";

const providers: ModelConfigProvider[] = [
  {
    id: "root", source: "both", baseUrl: "https://api.fixture.invalid/v1", api: "openai-completions",
    apiKey: "root-secret", apiKeySource: "models", apiKeyMode: "key", authType: "",
    headers: {}, models: [{ id: "shared-model", name: "Fixture", type: "chat", api: "openai-completions", input: ["text"] }], discoveredModels: [],
  },
  {
    id: "child-a", source: "both", baseUrl: "", api: "", apiKey: "child-a-secret", apiKeySource: "models", apiKeyMode: "key", authType: "",
    group: { parentId: "root", name: "Account A", inheritBaseUrl: true, inheritApi: true }, headers: {},
    models: [{ id: "shared-model", name: "Fixture", type: "chat", api: "", input: ["text"] }], discoveredModels: [],
  },
  {
    id: "child-b", source: "both", baseUrl: "https://override.fixture.invalid/v1", api: "openai-responses", apiKey: "child-b-secret", apiKeySource: "models", apiKeyMode: "key", authType: "",
    group: { parentId: "root", name: "Account B" }, headers: {},
    models: [{ id: "shared-model", name: "Fixture", type: "chat", api: "openai-responses", input: ["text"] }], discoveredModels: [],
  },
  {
    id: "oauth", source: "both", baseUrl: "https://api.fixture.invalid/v1", api: "openai-completions", apiKey: "", apiKeySource: "oauth", apiKeyMode: "key", authType: "oauth",
    group: { parentId: "root", name: "OAuth" }, headers: {}, models: [], discoveredModels: [],
  },
];

test("路由组：成员需要普通密钥、同模型与协议，并解析继承的接口地址和协议", () => {
  const candidates = eligibleRoutingModels(providers);
  expect(candidates.map(model => `${model.providerId}:${model.protocol}`)).toEqual([
    "root:openai-completions",
    "child-a:openai-completions",
    "child-b:openai-responses",
  ]);
  expect(routeBaseUrl("127.0.0.1:43210", "route-id", "anthropic-messages")).toBe("http://127.0.0.1:43210/route-id");
  expect(routeBaseUrl("127.0.0.1:43210", "route-id", "openai-completions")).toBe("http://127.0.0.1:43210/route-id/v1");
});


test("路由网关管理：创建密钥、路由成员与危险操作确认", async () => {
  const app = await open("./ui/RoutingGatewayPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("label:启动网关").catch(() => app.waitFor("label:停止网关"));
  await app.waitFor("label:复制 Base URL");
  expect(app.texts().some(text => text.includes("示例路由"))).toBe(true);

  await app.type("label:密钥名称", "测试用密钥");
  await app.press("label:创建密钥");
  await app.waitFor("fixture-one-time-key");
  await app.press("label:关闭密钥");
  expect(app.texts().some(text => text.includes("fixture-one-time-key"))).toBe(false);

  await app.type("label:路由名称", "第二条路由");
  await app.press("label:选择成员 Fixture A");
  await app.press("label:创建路由");
  await app.waitUntil(() => app.texts().some(text => text.includes("第二条路由")));
  await app.press("label:Edit >> nth=1");
  await app.waitFor("label:保存路由");
  await app.press("label:取消编辑");

  await app.press("label:启用成员 fixture-b");
  await app.waitUntil(() => app.accessibility("label:启用成员 fixture-b")?.checked === "true");
  await app.press("label:移除成员 >> nth=1");
  await app.waitUntil(() => !app.texts().some(text => text.includes("fixture-b")));

  await app.press("label:Revoke >> nth=1");
  await app.press("label:Confirm revocation");
  await app.waitUntil(() => !app.texts().some(text => text.includes("测试用密钥")));
});
