import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as base, expect } from "./fixtures";
import type { Page } from "playwright";
import { installLocalDshRuntime } from "./dsh-local-runtime";

export const LOCAL_MODEL_TITLE = "E2E 本地模型回复。";

/** 全部真实 DSH E2E 共用的小型离线模型目录；绝不读取或复制真实 ~/.dsh。 */
export function createIsolatedDshHome(baseUrl: string): string {
	const home = mkdtempSync(join(tmpdir(), "pideck-e2e-dsh-home-"));
	mkdirSync(join(home, "sessions"), { recursive: true });
	mkdirSync(join(home, "storages"), { recursive: true });
	writeFileSync(
		join(home, "settings.yaml"),
		[
			"permission:",
			"  defaultPreset: workspace-write",
			"agent-default-model:",
			"  provider: opencode-go",
			"  model: deepseek-v4-flash",
			"  reasoningEffort: max",
			"llm-pi-ai:",
			"  providers:",
			"    opencode-go:",
			"      api: openai-completions",
			"      baseURL: .loop_local_url.",
			"      apiKeyEnv: OPENCODE_GO_API_KEY",
			"      models:",
			"        - id: deepseek-v4-flash",
			"          name: deepseek-v4-flash",
			"          reasoningEfforts:",
			"            off: null",
			"            low: low",
			"            medium: medium",
			"            high: high",
			"            max: max",
			"        - id: deepseek-v4-pro",
			"        - id: glm-5.2",
			"          reasoningEfforts:",
			"            high: high",
			"            max: max",
			"        - id: gpt-5.4",
			"        - id: gpt-5.6",
			"llm-deepseek:",
			"  baseURL: https://127.0.0.1:1/anthropic",
			"  models:",
			"    - id: deepseek-v4-pro",
			"      name: DeepSeek-V4-Pro",
			"      contextWindow: 1048576",
			"",
		]
			.join("\n")
			.replace(".loop_local_url.", baseUrl),
	);
	// 凭据引用必须由 provider 的 apiKeyEnv 明确绑定，只有 refs 不代表已配置认证。
	writeFileSync(join(home, ".credentials.yaml"), "version: 1\nrefs:\n  DEEPSEEK_API_KEY: pideck-e2e-test-only-not-a-credential\n  OPENCODE_GO_API_KEY: pideck-e2e-test-only-not-a-credential\n");
	return home;
}

/** 仅接受回环连接；提供确定性的模型响应，不依赖真实服务商或 External 网络。 */
async function startLocalModelServer() {
	const requestCounts = { streaming: 0, nonStreaming: 0 };
	const server = createServer((request, response) => {
		let body = "";
		request.setEncoding("utf8");
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", () => {
			const streaming = JSON.parse(body || "{}").stream !== false;
			requestCounts[streaming ? "streaming" : "nonStreaming"]++;
			if (!streaming) {
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ id: "e2e-local", object: "chat.completion", model: "deepseek-v4-flash", choices: [{ index: 0, message: { role: "assistant", content: LOCAL_MODEL_TITLE }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
				return;
			}
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write(`data: ${JSON.stringify({ id: "e2e-local", object: "chat.completion.chunk", created: 1, model: "deepseek-v4-flash", choices: [{ index: 0, delta: { role: "assistant", content: LOCAL_MODEL_TITLE }, finish_reason: null }] })}\n\n`);
			response.end(`data: ${JSON.stringify({ id: "e2e-local", object: "chat.completion.chunk", created: 1, model: "deepseek-v4-flash", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\ndata: [DONE]\n\n`);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("本地模型测试 server 未绑定端口");
	const baseUrl = `http://127.0.0.1:${address.port}/v1`;
	return {
		baseUrl,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
			if (process.env.PIDECK_E2E_DSH_LOG_SUMMARY === "1") console.log("DSH_E2E_LOOPBACK_COUNTS", JSON.stringify(requestCounts));
		},
	};
}

/** app 依赖 seedSettings，确保每份 profile 在 Electron 启动前已安装运行时并绑定隔离目录。 */
export const test = base.extend({
	seedSettings: async ({ userDataRoot }, use) => {
		await installLocalDshRuntime(userDataRoot);
		const server = await startLocalModelServer();
		const home = createIsolatedDshHome(server.baseUrl);
		try {
			await use({ dshHomeDir: home, checkUpdateOnStartup: false });
		} finally {
			await server.close();
			if (!process.env.PIDECK_E2E_KEEP) await rm(home, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
		}
	},
});

/** 新建草稿后显式选择 DSH，避免测试误走默认 pi。 */
export async function openIsolatedDshSession(window: Page) {
	const newSession = window.getByRole("button", { name: "新建会话", exact: true }).first();
	await expect(newSession).toBeVisible({ timeout: 15_000 });
	// 安装文件已经就绪不等于渲染层的状态订阅已经收敛；等待后者后，
	// ensureSessionForSend 才不会按 checking/notInstalled 将显式 DSH 回落为默认 pi。
	await expect.poll(async () => await window.evaluate(async () => (await window.piDesktop.sessions.getDshRuntimeStatus()).state), { timeout: 30_000 }).toBe("installed");
	await newSession.click();
	const composer = window.locator(".composer .rich-input");
	await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	const backend = window.locator(".composer-bar-btn.backend");
	await backend.click();
	await window.getByRole("option", { name: "DSH", exact: true }).click();
	await expect(backend).toHaveAttribute("aria-label", "DSH");
	// 隔离项目仍需经过它自己的首次信任确认；CDP 发现先前部分用例的
	// DSH 弹层已成功选择，却被这个 modal 挡住，随后键盘发送才落到旧草稿。
	const trustButton = window.getByRole("button", { name: "继续信任此项目", exact: true });
	if (await trustButton.count()) await trustButton.click();
	await expect(trustButton).toHaveCount(0);
	await expect(backend).toHaveAttribute("aria-label", "DSH");
	return composer;
}

export { expect };
