import { createServer } from "node:http";
import type {} from "../src/renderer/src/types";
import { test as base, expect } from "./fixtures";
import { openFirstSession } from "./open-session";

const question = "Pi timeline: local runtime acceptance.";
const answer = "Pi timeline: local runtime reply.";
const acpName = "OpenCode local ACP";
const acpExecutable = process.env.PIDECK_E2E_OPENCODE_EXE;

const test = base.extend<{ loopbackModel: { baseUrl: string; calls: () => number } }>({
	loopbackModel: async ({}, use) => {
		let calls = 0;
		const server = createServer((req, res) => {
			if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
				res.writeHead(404).end();
				return;
			}
			req.resume();
			req.on("end", () => {
				calls++;
				const chunk = (delta: object, finish_reason: string | null) =>
					`data: ${JSON.stringify({
						id: "pi-timeline-acceptance",
						object: "chat.completion.chunk",
						created: 1,
						model: "timeline-probe",
						choices: [{ index: 0, delta, finish_reason }],
					})}\n\n`;
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write(chunk({ role: "assistant", content: answer }, null));
				res.end(chunk({}, "stop") + "data: [DONE]\n\n");
			});
		});
		await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
		const addr = server.address();
		if (!addr || typeof addr === "string") throw new Error("Local model listener missing");
		try {
			await use({ baseUrl: `http://127.0.0.1:${addr.port}/v1`, calls: () => calls });
		} finally {
			server.closeAllConnections();
			await new Promise<void>((done) => server.close(() => done()));
		}
	},
	seedSettings: async ({ loopbackModel, userDataRoot }, use) => {
		if (!acpExecutable) {
			await use({});
			return;
		}
		const model = "timeline-probe/timeline-probe";
		await use({
			acpEnabled: true,
			defaultAgentBackend: "pi",
			defaultAgentBackendManual: true,
			...(process.env.PIDECK_E2E_ACP_REMOUNT === "1" ? { sessionTabOpenMode: "permanent" } : {}),
			agentMemoryEnabled: false,
			checkUpdateOnStartup: false,
			acpTools: [
				{
					id: "local-opencode-acceptance",
					name: acpName,
					command: acpExecutable,
					args: ["acp"],
					enabled: true,
					env: {
						HOME: userDataRoot,
						USERPROFILE: userDataRoot,
						XDG_CONFIG_HOME: userDataRoot,
						XDG_CACHE_HOME: userDataRoot,
						XDG_DATA_HOME: userDataRoot,
						XDG_STATE_HOME: userDataRoot,
						GITHUB_TOKEN: "",
						GH_TOKEN: "",
						OPENCODE_DISABLE_AUTOUPDATE: "1",
						OPENCODE_DISABLE_MODELS_FETCH: "1",
						OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
						OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
						OPENCODE_CONFIG_CONTENT: JSON.stringify({
							model,
							small_model: model,
							autoupdate: false,
							share: "disabled",
							permission: "deny",
							enabled_providers: ["timeline-probe"],
							provider: {
								"timeline-probe": {
									npm: "@ai-sdk/openai-compatible",
									options: { baseURL: loopbackModel.baseUrl, apiKey: "local-dummy-acceptance-only" },
									models: { "timeline-probe": { name: "Timeline Probe", limit: { context: 8192, output: 1024 } } },
								},
							},
						}),
					},
				},
			],
		});
	},
	seedPiAgent: async ({ loopbackModel }, use) => {
		await use({
			settings: { defaultProvider: "timeline-probe", defaultModel: "timeline-probe", defaultThinkingLevel: "off" },
			models: {
				providers: {
					"timeline-probe": {
						baseUrl: loopbackModel.baseUrl,
						api: "openai-completions",
						apiKey: "local-dummy-acceptance-only",
						models: [{ id: "timeline-probe", name: "Timeline Probe", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 }],
					},
				},
			},
		});
	},
});

test("bundled local Pi sends and renders through the sole viewport", async ({ window, loopbackModel }) => {
	test.setTimeout(150_000);
	const composer = await openFirstSession(window);
	await composer.fill(question);
	await window.getByRole("button", { name: "发送", exact: true }).click();
	await expect.poll(loopbackModel.calls, { timeout: 85_000 }).toBeGreaterThan(0);
	const viewport = window.locator("[data-flat-timeline-viewport]:visible");
	await expect(viewport).toHaveCount(1);
	await expect(viewport.locator(".user-turn")).toContainText(question);
	await expect(viewport.locator("[data-final-answer]")).toContainText(answer);
	await expect(window.locator("[data-timeline-pages]")).toHaveCount(0);
	const conversation = window.locator(".chat-list-pane").getByRole("button", { name: /Pi timeline: local runtime reply/ });
	await expect(conversation).toHaveCount(1);
	await window.reload({ waitUntil: "domcontentloaded" });
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await expect(conversation).toHaveCount(1);
	await conversation.click();
	await expect(viewport).toHaveCount(1);
	await expect(viewport.locator(".user-turn")).toContainText(question);
	await expect(viewport.locator("[data-final-answer]")).toContainText(answer);
	const reply = viewport.locator("article.turn-row").filter({ has: window.locator("[data-final-answer]") });
	await reply.hover();
	await reply.getByTitle("多选分享", { exact: true }).click();
	const selection = window.getByRole("dialog", { name: "多选分享", exact: true });
	await expect(selection).toContainText(question);
	await expect(selection).toContainText(answer);
	await expect(viewport).toHaveCount(1);
	const copyAsText = selection.getByRole("button", { name: "分享为文本", exact: true });
	await expect(copyAsText).toBeEnabled();
	await selection.getByRole("button", { name: "取消全选", exact: true }).click();
	await expect(copyAsText).toBeDisabled();
	await selection.getByRole("button", { name: "全选", exact: true }).click();
	await expect(copyAsText).toBeEnabled();
	await window.keyboard.press("Escape");
	await expect(selection).toHaveCount(0);
	await expect(viewport).toHaveCount(1);
	await expect(viewport.locator("[data-final-answer]")).toContainText(answer);
	console.log("LOCAL_PI_TIMELINE", JSON.stringify({ modelRequests: loopbackModel.calls(), viewportCount: 1, userAndAnswerRendered: true, rendererRemount: true, multiSelect: true, modelEndpoint: "loopback" }));
	if (process.env.PIDECK_E2E_LOCAL_PI_MUTATIONS === "1") {
		const second = "Pi timeline: fork from this turn.";
		const activeComposer = window.locator(".composer[data-session-id]:visible");
		const source = await activeComposer.getAttribute("data-session-id");
		if (!source) throw new Error("Original Pi session is not opened");
		await activeComposer.locator(".rich-input").fill(second);
		await activeComposer.getByRole("button", { name: "发送", exact: true }).click();
		await expect(viewport.locator("[data-final-answer]")).toHaveCount(2);
		await expect(activeComposer.getByRole("button", { name: "发送", exact: true })).toBeVisible();
		const secondTurn = viewport.locator(".user-turn").filter({ hasText: second });
		const firstReply = viewport
			.locator("article.turn-row")
			.filter({ has: window.locator("[data-final-answer]") })
			.first();
		await firstReply.hover();
		await firstReply.getByRole("button", { name: "分叉", exact: true }).click();
		await expect.poll(() => activeComposer.getAttribute("data-session-id"), { timeout: 30_000 }).not.toBe(source);
		const branch = await activeComposer.getAttribute("data-session-id");
		if (!branch) throw new Error("Forked Pi session is not opened");
		await expect(viewport).toHaveCount(1);
		await expect(viewport.locator("[data-final-answer]")).toHaveCount(1);
		await expect(viewport.locator(".user-turn").first()).toContainText(question);
		await activeComposer.locator(".rich-input").fill(second);
		await activeComposer.getByRole("button", { name: "发送", exact: true }).click();
		await expect(viewport.locator("[data-final-answer]")).toHaveCount(2);
		await expect(activeComposer.getByRole("button", { name: "发送", exact: true })).toBeVisible();
		await expect(secondTurn).toHaveCount(1);
		await secondTurn.hover();
		await secondTurn.locator('[data-user-action="undo"]').click();
		const confirm = window.getByRole("dialog");
		await expect(confirm).toContainText("原地回退");
		await confirm.getByRole("button", { name: "撤销", exact: true }).click();
		await expect(activeComposer.locator(".rich-input")).toHaveText(second);
		await expect(activeComposer).toHaveAttribute("data-session-id", branch);
		await expect(viewport.locator(".user-turn")).toHaveCount(1);
		await expect(viewport.locator(".user-turn").first()).toContainText(question);
		await expect(viewport.locator("[data-final-answer]")).toHaveCount(1);
		console.log("LOCAL_PI_TIMELINE_MUTATIONS", JSON.stringify({ explicitReplyFork: true, branchKeptPrefix: true, undoPreservedBranch: true, removedBranchTurnReturnedToComposer: true, viewportCount: 1 }));
	}
});

test("official OpenCode ACP sends two turns through the sole viewport", async ({ window, loopbackModel }) => {
	test.skip(!acpExecutable, "Set PIDECK_E2E_OPENCODE_EXE to the official OpenCode executable");
	test.setTimeout(160_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const backend = window.locator(".composer-bar-btn.backend");
	await backend.click();
	await window.getByRole("option", { name: acpName, exact: true }).click();
	await expect(backend).toHaveAttribute("aria-label", acpName);
	const composer = window.locator(".composer .rich-input:visible");
	const viewport = window.locator("[data-flat-timeline-viewport]:visible");
	const prompts = ["Local ACP timeline: first turn.", "Local ACP timeline: second turn."];
	for (const [i, prompt] of prompts.entries()) {
		await composer.fill(prompt);
		await window.getByRole("button", { name: "发送", exact: true }).click();
		await expect(viewport).toHaveCount(1);
		await expect(viewport.locator(".user-turn").nth(i)).toContainText(prompt, { timeout: 65_000 });
		await expect(viewport.locator("[data-final-answer]").nth(i)).toContainText(answer, { timeout: 65_000 });
		await expect(window.getByRole("button", { name: "发送", exact: true })).toBeVisible();
	}
	expect(loopbackModel.calls()).toBeGreaterThanOrEqual(2);
	await expect(viewport.locator(".user-turn")).toHaveCount(2);
	console.log("REAL_ACP_TIMELINE", JSON.stringify({ agent: "OpenCode", stdioTurns: 2, viewportCount: 1, modelRequests: loopbackModel.calls(), modelEndpoint: "loopback" }));
	if (process.env.PIDECK_E2E_ACP_REMOUNT !== "1") return;
	const id = await window.locator(".composer[data-session-id]:visible").getAttribute("data-session-id");
	if (!id || !/^[\w-]+$/.test(id)) throw new Error("Real ACP session identifier is unavailable");
	await window.reload({ waitUntil: "domcontentloaded" });
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	// The previous renderer tab can disappear when an ACP session is restored
	// from the catalog. Re-open from the same path a user can use after reload.
	const saved = window
		.locator(".chat-list-pane")
		.getByRole("button", { name: /Local ACP timeline: first turn\./ })
		.first();
	await expect(saved).toBeVisible({ timeout: 20_000 });
	await saved.click();
	await expect(window.locator(".composer[data-session-id]:visible")).toHaveAttribute("data-session-id", id, { timeout: 30_000 });
	await expect(viewport).toHaveCount(1);
	await expect(viewport.locator(".user-turn")).toHaveCount(2);
	await expect(viewport.locator("[data-final-answer]")).toHaveCount(2);
	for (const [i, prompt] of prompts.entries()) {
		await expect(viewport.locator(".user-turn").nth(i)).toContainText(prompt);
		await expect(viewport.locator("[data-final-answer]").nth(i)).toContainText(answer);
	}
	const resumedPrompt = "Local ACP timeline: after reload.";
	const resumedComposer = window.locator(".composer[data-session-id]:visible");
	await expect(resumedComposer.locator(".rich-input")).toHaveAttribute("contenteditable", "true");
	await resumedComposer.locator(".rich-input").fill(resumedPrompt);
	await resumedComposer.getByRole("button", { name: "发送", exact: true }).click();
	await expect(viewport.locator(".user-turn").last()).toContainText(resumedPrompt);
	await expect(viewport.locator("[data-final-answer]")).toHaveCount(3, { timeout: 45_000 });
	await expect(viewport.locator("[data-final-answer]").last()).toContainText(answer);
	await expect(viewport).toHaveCount(1);
	console.log("REAL_ACP_REMOUNT", JSON.stringify({ agent: "OpenCode", restoredTurns: 2, resumedTurns: 1, viewportCount: 1, rendererRemount: true }));
});
