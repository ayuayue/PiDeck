import { expect, test } from "nsh/test";
import { createAcpCatalog, acpDefaultModel } from "./ui/acpCatalog";
import type { AcpToolInfo, PideckApi } from "./ui/api";

function tool(overrides: Partial<AcpToolInfo> = {}): AcpToolInfo {
  return { id: "claude", name: "Claude", command: "fixture", args: [], protocol: "acp", enabled: true,
    createdAt: 1, status: "installed", permissionLevel: "ask",
    sessionPreview: { revision: "r1", models: [], configOptions: [] }, ...overrides };
}

test("ACP 默认模型按工具显式设置优先于探测到的实际默认", () => {
  const models = [
    { id: "m1", provider: "Claude", name: "Model 1" },
    { id: "m2", provider: "Claude", name: "Model 2" },
  ];
  const item = tool({ defaultModelId: "m2", sessionPreview: { revision: "r1", defaultModelId: "m1", models, configOptions: [] } });
  expect(acpDefaultModel(item)?.id).toBe("m2");
  expect(acpDefaultModel({ ...item, defaultModelId: "missing" })?.id).toBe("m1");
});

test("ACP 后台目录探测限制并发且丢弃启动配置变更后的过期结果", async () => {
  let release!: (value: any) => void;
  let running = 0;
  let maxRunning = 0;
  const published: string[] = [];
  const api = {
    acpRefreshModels: async (id: string, revision: string) => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      if (id === "claude" && revision === "r1") await new Promise((resolve) => { release = resolve; });
      running--;
      return { revision, defaultModelId: "m1", models: [{ id: revision, provider: id, name: revision }], configOptions: [] };
    },
  } as unknown as PideckApi;
  const catalog = createAcpCatalog(api, (id, preview) => published.push(`${id}:${preview.revision}`));
  const claude = tool();
  const codex = tool({ id: "codex", name: "Codex", protocol: "codex-app-server" });
  const gemini = tool({ id: "gemini", name: "Gemini" });
  const state = (tools: AcpToolInfo[]) => ({ enabled: true, defaultBackend: "pi", defaultAcpToolId: "claude", tools });
  catalog.sync(state([claude, codex, gemini]));
  await Promise.resolve();
  await Promise.resolve();
  expect(maxRunning).toBeLessThanOrEqual(2);
  const revised = tool({ sessionPreview: { revision: "r2", models: [], configOptions: [] } });
  catalog.sync(state([revised, codex, gemini]));
  release({});
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(published).not.toContain("claude:r1");
  expect(published).toContain("claude:r2");
  expect(published).toContain("codex:r1");
  expect(published).toContain("gemini:r1");
});
