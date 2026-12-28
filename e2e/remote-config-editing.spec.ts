import type { ElectronApplication, Locator, Page } from "@playwright/test";
import type { McpConfigSnapshot } from "../src/shared/types/mcp";
import { test, expect } from "./fixtures";

const HOST = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
type RemoteAuthProvider = { provider: string; type: "api_key" | "oauth" | "unsupported"; configured: boolean };
type RemoteResourceFixture = {
	home: string;
	files: Array<{ root: "skills" | "agents-skills" | "prompts" | "extensions"; path: string; version: string; content: string }>;
	settings: Record<string, unknown>;
	settingsVersion: string;
	discovery: {
		projectResourcesAllowed: boolean;
		overrides: { disabledGlobalExtensions: string[]; disabledGlobalSkills: string[]; disabledGlobalPrompts: string[] };
		skills: Array<{ id: string; name: string; path: string; dir: string; sourceId: string; sourceLabel: string; description: string; enabled: boolean; managed: boolean }>;
		prompts: Array<{ name: string; path: string; sourceId: string; sourceLabel: string; description: string; enabled: boolean; managed: boolean }>;
		extensions: Array<{ source: string; path: string; sourceId: string; sourceLabel: string; physicalScope: "user" | "project"; enabled: boolean; managed: boolean }>;
	};
};
type RemoteFixtureState = {
	documents: Record<string, Record<string, Record<string, unknown>>>;
	versions: Record<string, number>;
	writes: Array<{ hostId: string; file: string; data: Record<string, unknown> }>;
	auth: Record<string, RemoteAuthProvider[]>;
	authVersions: Record<string, number>;
	authWrites: Array<{ hostId: string; expectedVersion: string; entries: Array<{ provider: string; apiKey?: string; retain?: true; source?: string }> }>;
	resources: Record<string, RemoteResourceFixture>;
	resourceRevision: number;
	resourceCalls: Array<{ hostId: string; input: Record<string, unknown> }>;
	probes: Array<{ hostId: string; force: boolean }>;
	failNext: boolean;
};

test.use({ seedPiAgent: { models: { providers: { localOnly: { baseUrl: "https://local.invalid", api: "openai-completions", models: [{ id: "local-model" }] } } }, settings: {}, auth: {} } });

test.beforeEach(async ({ app, window }) => {
	// 等主进程注册完产品 IPC，再替换隔离实例的处理器。
	await expect(window.getByRole("button", { name: "设置", exact: true })).toBeVisible({ timeout: 30_000 });
	// Replace only SSH IPC in the isolated Electron main process. No SSH socket or real profile is used.
	await app.evaluate(
		({ ipcMain }, { host, other }) => {
			const resourceVersion = (value: number) => value.toString(16).padStart(64, "0");
			const resources = Object.fromEntries(
				[host, other].map((id, index) => [
					id,
					{
						home: `/home/ssh-fixture-${index + 1}`,
						files: [
							{
								root: "skills",
								path: "remote-skill/SKILL.md",
								version: resourceVersion(1),
								content: '---\nname: remote-skill\ndescription: "Editable remote skill"\n---\n\nOriginal skill body\n',
							},
							{
								root: "prompts",
								path: "remote-prompt.md",
								version: resourceVersion(2),
								content: '---\ndescription: "Editable remote prompt"\n---\n\nOriginal prompt body\n',
							},
							{ root: "extensions", path: "remote-extension.ts", version: resourceVersion(3), content: "export const original = true;\n" },
						],
						settings: {},
						settingsVersion: resourceVersion(4),
						discovery: {
							projectResourcesAllowed: false,
							overrides: { disabledGlobalExtensions: [], disabledGlobalSkills: [], disabledGlobalPrompts: [] },
							skills: [],
							prompts: [],
							extensions: [],
						},
					},
				]),
			) as Record<string, RemoteResourceFixture>;
			const state: RemoteFixtureState = {
				documents: Object.fromEntries(
					[host, other].map((id, index) => [
						id,
						{
							"models.json": { providers: { [`remote${index + 1}`]: { baseUrl: `https://remote${index + 1}.invalid/v1`, api: "openai-completions", apiKey: "configured", models: [{ id: "remote-model", contextWindow: 32000, maxTokens: 4096 }] } }, unknownTop: { keep: true } },
							"settings.json": { defaultProvider: `remote${index + 1}`, defaultModel: "remote-model", compaction: { enabled: true }, retry: { maxRetries: 3 } },
							"trust.json": { "/srv/remote": true },
							"mcp.json": { mcpServers: { docs: { url: "https://remote.invalid/mcp" } } },
						},
					]),
				),
				versions: {},
				writes: [],
				auth: Object.fromEntries([host, other].map((id, index) => [id, [{ provider: `remote${index + 1}`, type: "api_key", configured: true }]])),
				authVersions: {},
				authWrites: [],
				resources,
				resourceRevision: 10,
				resourceCalls: [],
				probes: [],
				failNext: false,
			};
			Object.assign(globalThis, { remoteConfigFixture: state });
			const version = (id: string, file: string) => (state.versions[id + file] ?? 1).toString(16).padStart(64, "0");
			const authVersion = (id: string) => (state.authVersions[id] ?? 1).toString(16).padStart(64, "0");
			const authSnapshot = (id: string) => ({ kind: "remote-auth", hostId: id, version: authVersion(id), sha256: authVersion(id), providers: structuredClone(state.auth[id]) });
			const snapshot = (id: string, file: string) => {
				const data = structuredClone(state.documents[id][file]);
				const secrets: Array<{ path: string; status: "configured" }> = [];
				if (file === "models.json") for (const name of Object.keys(Reflect.get(data, "providers"))) secrets.push({ path: `providers.${name}.apiKey`, status: "configured" });
				return { kind: "remote", hostId: id, file: file.replace(".json", ""), version: version(id, file), sha256: version(id, file), data, secrets };
			};
			for (const channel of ["remote:hosts-list", "remote:connect", "config:get-raw", "config:save-raw", "config:replace-remote-auth", "remote:pi-resources", "remote:pi-mcp", "remote:pi-models"]) ipcMain.removeHandler(channel);
			ipcMain.handle("remote:hosts-list", () => ({ ok: true, status: "ready", hosts: [host, other].map((id, index) => ({ id, label: `SSH fixture ${index + 1}`, sshHost: "example.invalid", verified: true, disabled: false })), states: { [host]: "ready", [other]: "ready" } }));
			ipcMain.handle("remote:connect", () => ({ ok: true, status: "ready" }));
			ipcMain.handle("config:get-raw", (_event, file: string, options: { target: { kind: string; hostId: string } }) => {
				if (options?.target?.kind !== "ssh") throw new Error("fixture only supports SSH raw reads");
				const id = options.target.hostId;
				if (file === "auth.json") return { raw: "", remoteAuth: authSnapshot(id) };
				const remote = snapshot(id, file);
				return { raw: JSON.stringify(remote.data, null, 2), remote };
			});
			ipcMain.handle("config:save-raw", (_event, file: string, _raw: string, options: { target: { kind: string; hostId: string }; expectedVersion: string; document: { data: Record<string, unknown>; secretSources: unknown[] } }) => {
				const id = options.target.hostId;
				if (options.target.kind !== "ssh" || !state.documents[id]?.[file]) throw new Error("REMOTE_CONFIG_TARGET_INVALID");
				if (state.failNext) {
					state.failNext = false;
					throw new Error("REMOTE_CONFIG_VERSION_CONFLICT");
				}
				if (options.expectedVersion !== version(id, file)) throw new Error("REMOTE_CONFIG_VERSION_CONFLICT");
				state.documents[id][file] = structuredClone(options.document.data);
				state.writes.push({ hostId: id, file, data: structuredClone(options.document.data) });
				state.versions[id + file] = (state.versions[id + file] ?? 1) + 1;
				const remote = snapshot(id, file);
				return { valid: true, remote: { kind: "remote", hostId: id, file: remote.file, version: remote.version, sha256: remote.sha256 } };
			});
			ipcMain.handle("config:replace-remote-auth", (_event, input: { hostId: string; expectedVersion: string; entries: Array<{ provider: string; apiKey?: string; retain?: true; source?: string }> }) => {
				if (!state.auth[input.hostId]) throw new Error("REMOTE_CONFIG_TARGET_INVALID");
				if (input.expectedVersion !== authVersion(input.hostId)) throw new Error("REMOTE_CONFIG_VERSION_CONFLICT");
				state.authWrites.push(structuredClone(input));
				state.auth[input.hostId] = input.entries.map((entry) => ({ provider: entry.provider, type: "api_key", configured: true }));
				state.authVersions[input.hostId] = (state.authVersions[input.hostId] ?? 1) + 1;
				return { valid: true, remoteAuth: authSnapshot(input.hostId) };
			});
			ipcMain.handle("remote:pi-resources", (_event, hostId: string, input: Record<string, unknown>) => {
				const fixture = state.resources[hostId];
				if (!fixture) throw new Error("PI_RESOURCE_TARGET_INVALID");
				state.resourceCalls.push({ hostId, input: structuredClone(input) });
				const nextVersion = () => resourceVersion(++state.resourceRevision);
				const ref = input.ref as { root: string; path: string } | undefined;
				const find = () => fixture.files.find((file) => file.root === ref?.root && file.path === ref.path);
				if (input.action === "list") return structuredClone(fixture);
				if (input.action === "read") {
					const file = find();
					if (!file) throw new Error("PI_RESOURCE_NOT_FOUND");
					return structuredClone(file);
				}
				if (input.action === "write") {
					const file = find();
					if (!file || file.version !== input.expectedVersion) throw new Error("PI_RESOURCE_VERSION_CONFLICT");
					file.content = String(input.content ?? "");
					file.version = nextVersion();
					return structuredClone(file);
				}
				if (input.action === "delete") {
					const index = fixture.files.findIndex((file) => file.root === ref?.root && file.path === ref.path);
					if (index < 0) throw new Error("PI_RESOURCE_NOT_FOUND");
					fixture.files.splice(index, 1);
					return { applied: true };
				}
				if (input.action === "toggle" || input.action === "togglePackage" || input.action === "builtin") {
					fixture.settingsVersion = nextVersion();
					return { applied: true };
				}
				if (input.action === "packages") {
					const extensions = [{ id: "user:npm:remote-package", source: "npm:remote-package", scope: "user", enabled: true }];
					return { output: "", extensions };
				}
				throw new Error("PI_RESOURCE_FILE_INVALID");
			});
			// SSH 的 MCP 页与本地共用同一套表单：快照/保存/检测/登录都按主机走这条通道。
			const mcpState = { calls: [] as Array<{ hostId: string; input: Record<string, unknown> }> };
			Reflect.set(globalThis, "remoteMcpFixture", mcpState);
			ipcMain.handle("remote:pi-mcp", (_event, hostId: string, input: Record<string, unknown>) => {
				if (hostId !== host && hostId !== other) throw new Error("REMOTE_MCP_TARGET_INVALID");
				mcpState.calls.push({ hostId, input: structuredClone(input) });
				const home = state.resources[hostId].home;
				if (input.action === "facts") return { action: "facts", home, piVersion: "1.5.2" };
				if (input.action === "snapshot") {
					const writablePath = `${home}/.pi/agent/mcp.json`;
					const writableFile = { mcpServers: { docs: { url: "https://remote.invalid/mcp" } } };
					const snapshot: McpConfigSnapshot = {
						writablePath,
						writableFile,
						writableRaw: JSON.stringify(writableFile, null, 2) + "\n",
						revision: version(hostId, "mcp.json"),
						layers: [{ kind: "pi-agent", path: writablePath, exists: true, writable: true }],
						servers: [{ name: "docs", definition: writableFile.mcpServers.docs, originPath: writablePath, originScope: "pi-agent", ownedByWritable: true }],
						invalidServers: [],
						lowerLayerNames: [],
						oauthCredentialNames: [],
					};
					return { action: "snapshot", snapshot };
				}
				if (input.action === "save") return { action: "save", valid: true, revision: version(hostId, "mcp.json") };
				if (input.action === "list") return { action: "list", report: { servers: [{ name: "docs", state: "connected" }], errors: [] } };
				if (input.action === "login") return { action: "login", ok: true, output: "authorized" };
				return { action: "logout", ok: true, output: "ok" };
			});
			ipcMain.handle("remote:pi-models", (_event, id: string, force: boolean) => {
				state.probes.push({ hostId: id, force });
				const provider = id === host ? "remote1" : "remote2";
				const models = Array.from({ length: 160 }, (_, index) => ({ provider, id: `remote-model-${index}`, name: `SSH model ${index}`, contextWindow: 32000, maxTokens: 4096 }));
				return { ok: true, hostId: id, models, providers: [provider], count: models.length, at: Date.now() };
			});
		},
		{ host: HOST, other: OTHER },
	);
});

async function openConfig(window: Page, initialHostId?: string) {
	await window.evaluate((hostId) => {
		localStorage.setItem("pideck-config-last-tab", "config:models");
		localStorage.setItem("pideck-config-backend-pane", "pi");
		localStorage.setItem("pideck:command-palette-onboarding", "1");
		if (hostId) localStorage.setItem("pideck-config-last-target", JSON.stringify({ kind: "ssh", hostId }));
		else localStorage.removeItem("pideck-config-last-target");
	}, initialHostId);
	await window.reload();
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	await window.getByRole("button", { name: "设置", exact: true }).click();
	const settings = window.locator(".settings-modal");
	await settings.getByRole("tab", { name: "配置管理", exact: true }).click();
	return { settings, layout: settings.locator(".config-layout") };
}

async function expectHostMcp(app: ElectronApplication, layout: Locator) {
	await layout.getByRole("tab", { name: "MCP", exact: true }).click();
	const panel = layout.getByRole("tabpanel", { name: "MCP", exact: true });
	await expect(panel).toBeVisible();
	await expect(layout.locator(".config-raw-tab:visible")).toHaveCount(0);
	const calls = () => app.evaluate(() => Reflect.get(globalThis, "remoteMcpFixture").calls as Array<{ hostId: string; input: { action: string } }>);
	await expect.poll(calls).toContainEqual({ hostId: HOST, input: { action: "snapshot" } });
	await expect(panel.getByText("/home/ssh-fixture-1/.pi/agent/mcp.json")).toBeVisible({ timeout: 30_000 });
	expect((await calls()).every((call) => call.hostId === HOST)).toBe(true);
}

// 区分首次挂载时的 SSH 快照与从本机切换后对常驻 MCP 面板的刷新。
test("恢复已选 SSH 环境时 MCP 表单显示该主机的配置路径", async ({ app, window }) => {
	const { settings, layout } = await openConfig(window, HOST);
	await expect(settings.getByTestId("config-environment-status")).toHaveAttribute("data-kind", "ssh");
	await expectHostMcp(app, layout);
});

test("SSH 共享表单、模型目录、源文件保存及主机隔离", async ({ app, window }, testInfo) => {
	test.setTimeout(150_000);
	const errors: string[] = [];
	window.on("pageerror", (error) => errors.push(error.message));
	const { settings, layout } = await openConfig(window);
	await expect(settings.getByTestId("config-environment-status")).toHaveAttribute("data-kind", "local");
	await settings.getByTestId("config-env-trigger").click();
	await window.getByTestId(`config-env-ssh-${HOST}`).click();
	await expect(window.getByTestId("config-env-menu")).toBeHidden();
	await expect(settings.getByTestId("config-environment-status")).toHaveAttribute("data-kind", "ssh");
	await expect(layout.locator("[data-provider-head]").filter({ hasText: "remote1" })).toBeVisible();
	const catalog = layout.getByTestId("remote-model-catalog");
	await expect(catalog).toHaveAttribute("data-phase", "ready");
	await catalog.getByTestId("remote-model-probe-summary").click();
	await expect(catalog.getByTestId("remote-model-entry").first()).toContainText("SSH model");
	const catalogScroll = await catalog.evaluate((node) => {
		const outer = node.closest(".config-content");
		if (!(outer instanceof HTMLElement)) throw new Error("missing config scroll owner");
		const nestedScrollers = Array.from(node.querySelectorAll("*")).filter((child) => /^(auto|scroll)$/.test(getComputedStyle(child).overflowY) && child.scrollHeight > child.clientHeight + 1);
		return { top: outer.scrollTop, overflowing: outer.scrollHeight > outer.clientHeight, nested: nestedScrollers.length };
	});
	expect(catalogScroll.overflowing).toBe(true);
	expect(catalogScroll.nested).toBe(0);
	await catalog.getByTestId("remote-model-entry").first().hover();
	await window.mouse.wheel(0, 400);
	await expect.poll(() => catalog.evaluate((node) => node.closest(".config-content")?.scrollTop ?? 0)).toBeGreaterThan(catalogScroll.top + 100);
	await window.screenshot({ path: testInfo.outputPath("ssh-model-catalog-scroll.png") });
	await catalog.getByTestId("remote-model-probe-summary").click();
	await catalog.getByTestId("remote-model-probe").click();
	await expect(catalog).toHaveAttribute("data-phase", "ready");

	// Provider page stays mounted across tab navigation and participates in normal dirty/save-all handling.
	await layout.locator("[data-provider-head]").filter({ hasText: "remote1" }).getByTitle("编辑供应商配置", { exact: true }).click();
	const providerPage = layout.locator(".provider-add-page");
	const url = providerPage.getByRole("textbox", { name: "Base URL", exact: true });
	await url.fill("https://edited.remote.invalid/v1");
	await layout.getByRole("tab", { name: "设置", exact: true }).click();
	await expect(layout.locator(".config-settings-tab")).toBeVisible();
	await layout.getByRole("tab", { name: "模型", exact: true }).click();
	await expect(url).toHaveValue("https://edited.remote.invalid/v1");
	await settings.getByRole("button", { name: "保存", exact: true }).first().click();
	await expect(providerPage).toHaveCount(0);
	await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture").writes.length)).toBe(1);
	await layout.getByRole("tab", { name: "源文件", exact: true }).click();
	const raw = layout.locator(".config-raw-tab:visible");
	await expect(raw.locator('.pierre-editor-host [contenteditable="true"]')).toContainText("edited.remote.invalid");
	await raw.getByRole("combobox").click();
	await expect(window.getByRole("option", { name: "auth.json", exact: true })).toHaveCount(1);
	await window.getByRole("option", { name: "models.json", exact: true }).click();
	const draft = { providers: { remote1: { baseUrl: "https://source.remote.invalid", api: "openai-completions", apiKey: "configured", models: [{ id: "remote-model" }] } }, unknownTop: { keep: true }, explicitNull: null };
	await raw.locator('.pierre-editor-host [contenteditable="true"]').click();
	await window.keyboard.press("ControlOrMeta+A");
	await window.keyboard.insertText(JSON.stringify(draft, null, 2));
	await app.evaluate(() => {
		Reflect.get(globalThis, "remoteConfigFixture").failNext = true;
	});
	await settings.getByRole("button", { name: "保存", exact: true }).first().click();
	await expect(layout.getByRole("alert")).toBeVisible();
	await expect(raw.locator('.pierre-editor-host [contenteditable="true"]')).toContainText("source.remote.invalid");
	await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture").writes.length)).toBe(1);
	await layout.getByRole("button", { name: "重新读取", exact: true }).click();
	const confirm = window.getByRole("alertdialog");
	await expect(confirm).toContainText("未保存更改");
	await confirm.getByRole("button", { name: "取消", exact: true }).click();
	await expect(raw.locator('.pierre-editor-host [contenteditable="true"]')).toContainText("source.remote.invalid");
	await layout.getByRole("button", { name: "重新读取", exact: true }).click();
	await window.getByRole("alertdialog").getByRole("button", { name: "重新读取", exact: true }).click();
	await expect(raw.locator('.pierre-editor-host [contenteditable="true"]')).toContainText("edited.remote.invalid");
	await raw.locator('.pierre-editor-host [contenteditable="true"]').click();
	await window.keyboard.press("ControlOrMeta+A");
	await window.keyboard.insertText(JSON.stringify(draft, null, 2));
	await settings.getByRole("button", { name: "保存", exact: true }).first().click();
	await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture").writes.length)).toBe(2);
	await expect(layout.getByRole("alert")).toHaveCount(0);
	await window.screenshot({ path: testInfo.outputPath("ssh-source-editor.png") });
	await layout.getByRole("tab", { name: "模型", exact: true }).click();
	await expect(layout.locator("[data-provider-head]").filter({ hasText: "remote1" })).toBeVisible();
	await window.screenshot({ path: testInfo.outputPath("ssh-model-editor.png") });

	// The same save button routes settings, trust and the MCP file to the selected host.
	await layout.getByRole("tab", { name: "设置", exact: true }).click();
	await layout.locator('.config-settings-tab input[type="number"][max="50"]').fill("7");
	await settings.getByRole("button", { name: "保存", exact: true }).first().click();
	await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture").writes.length)).toBe(3);
	await layout.getByRole("tab", { name: "信任", exact: true }).click();
	const trust = layout.locator(".config-trust-tab");
	await trust.getByRole("textbox").fill("/srv/added-from-ui");
	await trust.getByRole("button", { name: "添加目录", exact: true }).click();
	await settings.getByRole("button", { name: "保存", exact: true }).first().click();
	await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture").writes.length)).toBe(4);
	// MCP 页在 SSH 上也是同一套表单（不再是文本编辑器）：列表来自该主机的 mcp.json 快照。
	await expectHostMcp(app, layout);

	// Authentication uses the same form as local, but every mutation is bound to this host.
	await layout.getByRole("tab", { name: "认证", exact: true }).click();
	await expect(layout.getByText("remote1", { exact: true })).toBeVisible();
	let providerHead = layout.getByText("remote1", { exact: true }).locator("..");
	await providerHead.click();
	const authCard = providerHead.locator("..");
	await authCard.locator('input[type="password"]').fill("new-remote-secret");
	await settings.getByRole("button", { name: "保存", exact: true }).first().click();
	await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture").authWrites.length)).toBe(1);
	providerHead = layout.getByText("remote1", { exact: true }).locator("..");
	await providerHead.getByTitle("复制", { exact: true }).click();
	await settings.getByRole("button", { name: "保存", exact: true }).first().click();
	await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture").authWrites.length)).toBe(2);
	providerHead = layout.getByText("remote1-copy", { exact: true }).locator("..");
	await providerHead.getByTitle("删除", { exact: true }).click();
	await window.getByRole("alertdialog").getByRole("button", { name: "删除", exact: true }).click();
	await settings.getByRole("button", { name: "保存", exact: true }).first().click();
	await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture").authWrites.length)).toBe(3);
	await expect(layout.getByText("remote1-copy", { exact: true })).toHaveCount(0);

	// Skill and prompt editors write their full source through the host-bound resource facade.
	await layout.getByRole("tab", { name: "技能", exact: true }).click();
	await expect(layout.getByText("remote-skill", { exact: true })).toBeVisible();
	let resourceRow = layout.locator("tbody tr").filter({ hasText: "remote-skill" }).first();
	await resourceRow.getByTitle("编辑", { exact: true }).click();
	let editor = layout.locator(".prompts-editor-modal");
	await expect(editor.locator('.pierre-editor-host [contenteditable="true"]')).toContainText("Original skill body");
	await editor.locator('.pierre-editor-host [contenteditable="true"]').click();
	await window.keyboard.press("ControlOrMeta+A");
	await window.keyboard.insertText('---\nname: remote-skill\ndescription: "Editable remote skill"\n---\n\nEdited remote skill body\n');
	await settings.getByRole("button", { name: "保存", exact: true }).first().click();
	await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture").resourceCalls.some((call: { input: { action: string; content?: string } }) => call.input.action === "write" && call.input.content?.includes("Edited remote skill body")))).toBe(true);
	await editor.getByTitle("关闭", { exact: true }).click();

	await layout.getByRole("tab", { name: "提示词模板", exact: true }).click();
	resourceRow = layout.locator("tbody tr").filter({ hasText: "remote-prompt" }).first();
	await expect(resourceRow).toBeVisible();
	await resourceRow.getByRole("button", { name: "编辑", exact: true }).click();
	editor = layout.locator(".prompts-editor-modal");
	await expect(editor.locator('.pierre-editor-host [contenteditable="true"]')).toContainText("Original prompt body");
	await editor.locator('.pierre-editor-host [contenteditable="true"]').click();
	await window.keyboard.press("ControlOrMeta+A");
	await window.keyboard.insertText("Edited remote prompt body\n");
	await settings.getByRole("button", { name: "保存", exact: true }).first().click();
	await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture").resourceCalls.some((call: { input: { action: string; content?: string } }) => call.input.action === "write" && call.input.content === "Edited remote prompt body\n"))).toBe(true);
	await expect(editor).toBeHidden();

	// A fixed-root extension opens the same source editor; package rows remain a separate Pi CLI operation.
	await layout.getByRole("tab", { name: "扩展", exact: true }).click();
	await expect(layout.getByText("remote-extension.ts", { exact: true }).first()).toBeVisible();
	await expect(layout.getByText("remote-package", { exact: true })).toBeVisible();
	await layout.getByTitle("编辑扩展源文件", { exact: true }).click();
	const sourceDialog = window.getByRole("dialog").filter({ hasText: "编辑扩展源文件" });
	await expect(sourceDialog.locator('.pierre-editor-host [contenteditable="true"]')).toContainText("original = true");
	await sourceDialog.locator('.pierre-editor-host [contenteditable="true"]').click();
	await window.keyboard.press("ControlOrMeta+A");
	await window.keyboard.insertText("export const remoteEdited = true;\n");
	await sourceDialog.getByRole("button", { name: "保存", exact: true }).click();
	await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture").resourceCalls.some((call: { input: { action: string; content?: string } }) => call.input.action === "write" && call.input.content?.includes("remoteEdited")))).toBe(true);
	await sourceDialog.locator("button").filter({ hasText: "关闭" }).first().click();

	await layout.getByRole("tab", { name: "模型", exact: true }).click();
	await settings.getByTestId("config-env-trigger").click();
	const beforeSwitch = await app.evaluate(() => (Reflect.get(globalThis, "remoteConfigFixture") as RemoteFixtureState).resourceCalls);
	expect(beforeSwitch.every((call) => call.hostId === HOST)).toBe(true);
	await window.getByTestId(`config-env-ssh-${OTHER}`).click();
	await expect(window.getByTestId("config-env-menu")).toBeHidden();
	await expect(layout.locator("[data-provider-head]").filter({ hasText: "remote2" })).toBeVisible();
	await expect(layout.locator("[data-provider-head]").filter({ hasText: "remote1" })).toHaveCount(0);
	await layout.locator("[data-provider-head]").filter({ hasText: "remote2" }).getByTitle("编辑供应商配置", { exact: true }).click();
	await providerPage.getByRole("textbox", { name: "Base URL", exact: true }).fill("https://second-host.edited.invalid");
	await settings.getByTestId("config-env-trigger").click();
	await expect(window.getByTestId("config-env-menu")).toBeVisible();
	await window.getByTestId("config-env-local").click();
	await expect(window.getByTestId("config-env-switch-confirm")).toBeVisible();
	await window.getByTestId("config-env-switch-save").click();
	await expect(layout.locator("[data-provider-head]").filter({ hasText: "localOnly" })).toBeVisible();
	const state = await app.evaluate(() => Reflect.get(globalThis, "remoteConfigFixture") as RemoteFixtureState);
	expect(state.writes.map((write) => [write.hostId, write.file])).toEqual([
		[HOST, "models.json"],
		[HOST, "models.json"],
		[HOST, "settings.json"],
		[HOST, "trust.json"],
		[OTHER, "models.json"],
	]);
	expect(state.writes[1].data.explicitNull).toBeNull();
	expect(state.writes[2].data.retry).toMatchObject({ maxRetries: 7 });
	expect(state.writes[3].data["/srv/added-from-ui"]).toBe(true);
	// MCP 走 remote:pi-mcp，不再混进 config:save-raw 的写入列表。
	expect(state.writes.some((write) => write.file === "mcp.json")).toBe(false);
	expect(state.authWrites.map((write) => write.hostId)).toEqual([HOST, HOST, HOST]);
	expect(state.authWrites[0].entries).toHaveLength(1);
	expect(state.authWrites[0].entries[0]).toMatchObject({ provider: "remote1" });
	expect(typeof state.authWrites[0].entries[0].apiKey).toBe("string");
	expect(state.authWrites[1].entries).toContainEqual({ provider: "remote1-copy", retain: true, source: "remote1" });
	expect(state.authWrites[2].entries).toEqual([{ provider: "remote1", retain: true, source: "remote1" }]);
	// 切换主机后 MCP 重新探测接管扩展，只允许读取第二台主机的清单，不能把前一台的编辑写过去。
	const nextCalls = state.resourceCalls.slice(beforeSwitch.length);
	expect(nextCalls).toContainEqual(expect.objectContaining({ hostId: OTHER, input: expect.objectContaining({ action: "list" }) }));
	for (const { hostId, input } of nextCalls) {
		expect(hostId).toBe(OTHER);
		expect(input.action === "list" || (input.action === "packages" && input.operation === "list")).toBe(true);
	}
	expect(state.resourceCalls.some((call) => call.input.action === "write" && String(call.input.content).includes("Edited remote skill body"))).toBe(true);
	expect(state.probes.some((probe) => probe.hostId === HOST && probe.force)).toBe(true);
	expect(errors).toEqual([]);
});
