import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { CloudSyncManager } from "../src/main/cloudSync/CloudSyncManager.ts";
import { decryptPayload, encryptPayload } from "../src/main/cloudSync/EncryptionService.ts";
import { createTextFileBundle } from "../src/main/cloudSync/payload.ts";
import { createDefaultExternalEditorSettings } from "../src/shared/types/project.ts";

const PASSWORD = "correct horse battery staple";

function minimalSettings() {
	return {
		theme: "dark",
		accent: "green",
		favoriteModels: [],
		externalEditors: createDefaultExternalEditorSettings(),
	};
}

/** 内存对象存储：模拟 S3 的条件写入语义。 */
class InMemoryStorage {
	objects = new Map();
	connectCalls = 0;

	async connect() {
		this.connectCalls += 1;
		return { account: { id: "mem", name: "memory" } };
	}
	async disconnect() {}
	async getAccount() {
		return { id: "mem", name: "memory" };
	}
	async getCapabilities() {
		return { revisions: true, conditionalWrites: true, atomicReplacement: true };
	}
	async readObject(key) {
		const entry = this.objects.get(key);
		if (!entry) return { found: false, key, bytes: null };
		return { found: true, key, bytes: entry.bytes, revision: entry.revision };
	}
	async writeObject(key, bytes, options) {
		const existing = this.objects.get(key);
		if (options?.expectedRevision === null && existing) {
			const err = new Error("conditional");
			err.code = "conditional_write_conflict";
			throw err;
		}
		if (typeof options?.expectedRevision === "string" && (!existing || existing.revision !== options.expectedRevision)) {
			const err = new Error("conditional");
			err.code = "conditional_write_conflict";
			throw err;
		}
		const revision = `rev-${this.objects.size + 1}`;
		this.objects.set(key, { bytes, revision });
		return { created: !existing, revision };
	}
	async deleteObject(key) {
		return { deleted: this.objects.delete(key) };
	}
}

test("manager setup/unlock/lock lifecycle keeps the password out of the state file", async () => {
	const base = await mkdtemp(join(tmpdir(), "pideck-cloud-mgr-"));
	try {
		const userDataDir = join(base, "userData");
		const homeDir = join(base, "home");
		await mkdir(userDataDir, { recursive: true });

		const manager = new CloudSyncManager({
			userDataDir,
			homeDir,
			deviceName: "test",
			appVersion: "0.0.0-test",
			listProjects: () => [],
			listSessionRecords: () => [],
			getDesktopSettings: minimalSettings,
			updateDesktopSettings: async () => undefined,
		});
		await manager.initialize();
		assert.equal(manager.securityState(), "NO_KEY");

		await manager.setupMasterKey(PASSWORD);
		assert.equal(manager.securityState(), "UNLOCKED");

		await manager.lock();
		assert.equal(manager.securityState(), "LOCKED");
		// 错误密码解锁失败
		assert.equal(await manager.unlock("wrong password!!"), false);
		assert.equal(await manager.unlock(PASSWORD), true);
		assert.equal(manager.securityState(), "UNLOCKED");

		// 状态文件里不能出现明文密码或派生 key
		const raw = await readFile(join(userDataDir, "cloud-sync-state.json"), "utf8");
		assert.ok(!raw.includes(PASSWORD));
		assert.ok(!raw.includes("correct"));
		const parsed = JSON.parse(raw);
		assert.ok(parsed.masterKeyConfig.salt);
		assert.ok(!parsed.providers || Object.keys(parsed.providers).length === 0);
		await manager.dispose();
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});

test("manager seals provider credentials and syncs a selected session end to end", async () => {
	const base = await mkdtemp(join(tmpdir(), "pideck-cloud-mgr-"));
	try {
		const userDataDir = join(base, "userData");
		const homeDir = join(base, "home");
		const sessionsDir = join(homeDir, ".pi", "agent", "sessions", "2026");
		await mkdir(sessionsDir, { recursive: true });
		const sessionFile = join(sessionsDir, "session-a.jsonl");
		await writeFile(sessionFile, '{"type":"session_info","name":"A"}\n{"role":"user","content":"hi"}\n', "utf8");

		const storage = new InMemoryStorage();
		let records = [
			{
				id: "session-a",
				projectId: "__global__",
				title: "Session A",
				source: "pi",
				environment: "native",
				filePath: sessionFile,
				preview: "hi",
				messageCount: 1,
				status: "active",
				createdAt: 1,
				updatedAt: 1,
			},
		];

		const manager = new CloudSyncManager({
			userDataDir,
			homeDir,
			deviceName: "test",
			appVersion: "0.0.0-test",
			listProjects: () => [],
			listSessionRecords: () => records,
			getDesktopSettings: minimalSettings,
			updateDesktopSettings: async () => undefined,
			// 注入内存存储替代真实 S3 适配器
			createAdapter: () => storage,
		});
		await manager.initialize();
		await manager.setupMasterKey(PASSWORD);
		await manager.configureProvider({
			provider: "s3",
			config: {
				endpoint: "https://example.invalid",
				region: "us-east-1",
				bucket: "bucket",
				accessKeyId: "ak",
				secretAccessKey: "sk",
			},
		});
		const snapshot = manager.getStateSnapshot();
		assert.equal(snapshot.providers.s3.configured, true);
		// 凭据不进 renderer 快照
		assert.ok(!JSON.stringify(snapshot).includes("secretAccessKey"));
		assert.ok(!JSON.stringify(snapshot).includes("sk"));

		// 连接 Provider（真实流程由设置页发起；测试注入内存存储）
		await manager.connectProvider("s3");

		// 扫描并选中会话
		const tree = await manager.scanSelection();
		const globalNode = tree.projects.find((node) => node.projectId === "__global__");
		assert.ok(globalNode);
		assert.equal(globalNode.sessions.length, 1);
		const selectionId = globalNode.sessions[0].selectionId;
		await manager.updateSelection({ selectedSessionIds: [selectionId], selectedResourceIds: [] });

		// 同步：上传会话对象 + 索引
		const result = await manager.syncNow();
		assert.equal(result.pushed, true);
		assert.ok(storage.objects.has("pideck-index.json"));
		assert.ok(storage.objects.has("pideck-sessions/session-a.jsonl.enc"));
		assert.equal(manager.getStateSnapshot().localVersion, 1);

		// 明文未出现在存储对象中（会话正文已加密）
		const sessionObject = storage.objects.get("pideck-sessions/session-a.jsonl.enc");
		const sessionRaw = Buffer.from(sessionObject.bytes).toString("utf8");
		assert.ok(!sessionRaw.includes('"role":"user"'));

		// 重启（新实例同目录）→ 锁定；解锁后重复同步不重复上传
		const manager2 = new CloudSyncManager({
			userDataDir,
			homeDir,
			deviceName: "test",
			appVersion: "0.0.0-test",
			listProjects: () => [],
			listSessionRecords: () => records,
			getDesktopSettings: minimalSettings,
			updateDesktopSettings: async () => undefined,
			createAdapter: () => storage,
		});
		await manager2.initialize();
		assert.equal(manager2.securityState(), "LOCKED");
		assert.equal(await manager2.unlock(PASSWORD), true);
		await manager2.connectProvider("s3");
		const storageSizeBefore = storage.objects.size;
		const idle = await manager2.syncNow();
		assert.equal(idle.pushed, false);
		assert.equal(storage.objects.size, storageSizeBefore);
		await manager.dispose();
		await manager2.dispose();
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});

test("manager shrink guard blocks pushing an emptied selection", async () => {
	const base = await mkdtemp(join(tmpdir(), "pideck-cloud-mgr-"));
	try {
		const userDataDir = join(base, "userData");
		const homeDir = join(base, "home");
		const sessionsDir = join(homeDir, ".pi", "agent", "sessions");
		await mkdir(sessionsDir, { recursive: true });
		const sessionFile = join(sessionsDir, "session-a.jsonl");
		await writeFile(sessionFile, '{"role":"user","content":"hi"}\n', "utf8");

		const storage = new InMemoryStorage();
		const manager = new CloudSyncManager({
			userDataDir,
			homeDir,
			deviceName: "test",
			appVersion: "0.0.0-test",
			listProjects: () => [],
			listSessionRecords: () => [],
			getDesktopSettings: minimalSettings,
			updateDesktopSettings: async () => undefined,
			createAdapter: () => storage,
		});
		await manager.initialize();
		await manager.setupMasterKey(PASSWORD);
		await manager.configureProvider({
			provider: "s3",
			config: {
				endpoint: "https://example.invalid",
				region: "us-east-1",
				bucket: "bucket",
				accessKeyId: "ak",
				secretAccessKey: "sk",
			},
		});
		await manager.connectProvider("s3");
		const tree = await manager.scanSelection();
		const selectionId = tree.projects[0].sessions[0].selectionId;
		await manager.updateSelection({ selectedSessionIds: [selectionId], selectedResourceIds: [] });
		const pushed = await manager.syncNow();
		assert.equal(pushed.pushed, true);

		// 清空选择但未显式确认 → 缩水保护阻止上传
		await manager.updateSelection({ selectedSessionIds: [], selectedResourceIds: [] });
		const blocked = await manager.syncNow();
		assert.equal(blocked.pushed, false);
		assert.equal(manager.getStateSnapshot().syncState, "BLOCKED");

		// 显式确认后才允许清空
		const confirmed = await manager.syncNow({ allowShrink: true });
		assert.equal(confirmed.pushed, true);
		await manager.dispose();
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});

test("manager three-way merge: both sides changed produces a resolvable conflict", async () => {
	const base = await mkdtemp(join(tmpdir(), "pideck-cloud-mgr-"));
	try {
		const userDataDir = join(base, "userData");
		const home1 = join(base, "home1");
		const home2 = join(base, "home2");
		const sessions1 = join(home1, ".pi", "agent", "sessions");
		const sessions2 = join(home2, ".pi", "agent", "sessions");
		await mkdir(sessions1, { recursive: true });
		await mkdir(sessions2, { recursive: true });
		const sessionFile1 = join(sessions1, "session-a.jsonl");
		const sessionFile2 = join(sessions2, "session-a.jsonl");
		await writeFile(sessionFile1, '{"role":"user","content":"v1"}\n', "utf8");

		const storage = new InMemoryStorage();
		const manager1 = new CloudSyncManager({
			userDataDir,
			homeDir: home1,
			deviceName: "dev-1",
			appVersion: "0.0.0-test",
			listProjects: () => [],
			listSessionRecords: () => [],
			getDesktopSettings: minimalSettings,
			updateDesktopSettings: async () => undefined,
			createAdapter: () => storage,
		});
		await manager1.initialize();
		await manager1.setupMasterKey(PASSWORD);
		await manager1.configureProvider({
			provider: "s3",
			config: { endpoint: "https://example.invalid", region: "us-east-1", bucket: "bucket", accessKeyId: "ak", secretAccessKey: "sk" },
		});
		await manager1.connectProvider("s3");

		// 设备 1 首次推送（base v1）
		const tree1 = await manager1.scanSelection();
		const selectionId = tree1.projects[0].sessions[0].selectionId;
		await manager1.updateSelection({ selectedSessionIds: [selectionId], selectedResourceIds: [] });
		await manager1.syncNow();

		// 设备 2 用不同内容同步同一会话（远端 v2）
		await writeFile(sessionFile2, '{"role":"user","content":"v2-remote"}\n', "utf8");
		const manager2 = new CloudSyncManager({
			userDataDir: join(base, "userData2"),
			homeDir: home2,
			deviceName: "dev-2",
			appVersion: "0.0.0-test",
			listProjects: () => [],
			listSessionRecords: () => [],
			getDesktopSettings: minimalSettings,
			updateDesktopSettings: async () => undefined,
			createAdapter: () => storage,
		});
		await manager2.initialize();
		await manager2.setupMasterKey(PASSWORD);
		await manager2.configureProvider({
			provider: "s3",
			config: { endpoint: "https://example.invalid", region: "us-east-1", bucket: "bucket", accessKeyId: "ak", secretAccessKey: "sk" },
		});
		await manager2.connectProvider("s3");
		// 设备 2 是新设备：preferLocal 允许在无 base 时直接推送其本地内容到云端
		await manager2.setStrategy("preferLocal");
		const tree2 = await manager2.scanSelection();
		await manager2.updateSelection({ selectedSessionIds: [tree2.projects[0].sessions[0].selectionId], selectedResourceIds: [] });
		await manager2.syncNow();
		await manager2.dispose();

		// 设备 1 本地也改（v2-local），触发三方合并 → 冲突
		await writeFile(sessionFile1, '{"role":"user","content":"v2-local"}\n', "utf8");
		const conflicted = await manager1.syncNow();
		assert.equal(conflicted.pushed, false);
		assert.equal(manager1.getStateSnapshot().syncState, "CONFLICT");
		const conflicts = manager1.getStateSnapshot().conflicts;
		assert.equal(conflicts.length, 1);
		assert.equal(conflicts[0].kind, "session");

		// 选择远端版本 → 下载并落地，冲突清除
		const resolved = await manager1.resolveConflicts([{ id: conflicts[0].id, choice: "remote" }]);
		assert.equal(resolved.pulled, true);
		assert.equal(manager1.getStateSnapshot().conflicts.length, 0);
		assert.equal(manager1.getStateSnapshot().syncState, "IDLE");
		const localContent = await readFile(sessionFile1, "utf8");
		assert.match(localContent, /v2-remote/);
		await manager1.dispose();
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});

test("cloud sync pushes edits without changing the selection and preserves them when the index advances", async (t) => {
	const base = await mkdtemp(join(tmpdir(), "pideck-cloud-edit-"));
	t.after(() => rm(base, { recursive: true, force: true }));
	const storage = new InMemoryStorage();
	const homeDir = join(base, "home");
	const promptsDir = join(homeDir, ".pi", "agent", "prompts");
	await mkdir(promptsDir, { recursive: true });
	const promptPath = join(promptsDir, "draft.md");
	const otherPromptPath = join(promptsDir, "other.md");
	await writeFile(promptPath, "draft version 1");
	await writeFile(otherPromptPath, "other version 1");
	const manager = new CloudSyncManager({
		userDataDir: join(base, "userData"),
		homeDir,
		deviceName: "test",
		appVersion: "0.0.0-test",
		listProjects: () => [],
		listSessionRecords: () => [],
		getDesktopSettings: minimalSettings,
		updateDesktopSettings: async () => undefined,
		createAdapter: () => storage,
	});
	t.after(() => manager.dispose());
	await manager.initialize();
	await manager.setupMasterKey(PASSWORD);
	await manager.configureProvider({
		provider: "s3",
		config: { endpoint: "https://example.invalid", region: "us-east-1", bucket: "bucket", accessKeyId: "ak", secretAccessKey: "sk" },
	});
	await manager.connectProvider("s3");
	const tree = await manager.scanSelection();
	const prompts = tree.projects.flatMap((project) => project.resources).filter((resource) => resource.category === "prompts");
	assert.equal(prompts.length, 2);
	await manager.updateSelection({ selectedSessionIds: [], selectedResourceIds: prompts.map((resource) => resource.selectionId) });
	assert.equal((await manager.syncNow()).pushed, true);

	const indexKey = "pideck-index.json";
	const readIndex = async () => {
		const file = JSON.parse(Buffer.from(storage.objects.get(indexKey).bytes).toString("utf8"));
		return { file, index: await decryptPayload(file, PASSWORD) };
	};
	const getPrompts = (index) => index.projects.find((project) => project.projectId === "__global__").resources.prompts;

	await writeFile(promptPath, "draft version 2");
	assert.equal((await manager.syncNow()).pushed, true);
	const { index, file } = await readIndex();
	assert.equal(getPrompts(index).find((bundle) => bundle.relativePath.endsWith("/draft.md")).content, "draft version 2");
	assert.equal((await manager.syncNow()).reason, "Already up to date");

	const bundles = getPrompts(index);
	const other = bundles.findIndex((bundle) => bundle.relativePath.endsWith("/other.md"));
	bundles[other] = createTextFileBundle(bundles[other].relativePath, "other version 2");
	const remote = await encryptPayload(index, PASSWORD, "another-device", "another device", "0.0.0-test", file.meta.version);
	await storage.writeObject(indexKey, Buffer.from(JSON.stringify(remote)));
	await writeFile(promptPath, "draft version 3");

	assert.deepEqual(await manager.syncNow(), { pushed: true, pulled: true });
	assert.equal(await readFile(promptPath, "utf8"), "draft version 3");
	assert.equal(await readFile(otherPromptPath, "utf8"), "other version 2");
	assert.equal((await manager.syncNow()).reason, "Already up to date");
});

test("manager records missing extensions and retries install (M5)", async () => {
	const base = await mkdtemp(join(tmpdir(), "pideck-cloud-mgr-"));
	try {
		const userDataDir = join(base, "userData");
		const homeDir = join(base, "home");
		const agentDir = join(homeDir, ".pi", "agent");
		const sessionsDir = join(agentDir, "sessions");
		await mkdir(sessionsDir, { recursive: true });
		// 全局 settings.json 声明两个包扩展
		await writeFile(
			join(agentDir, "settings.json"),
			JSON.stringify({
				packages: ["npm:pi-tracker", { source: "github:org/repo", version: "v1.0.0" }],
			}),
			"utf8",
		);

		const storage = new InMemoryStorage();
		const installed = new Set();
		let githubOk = false;
		const manager = new CloudSyncManager({
			userDataDir,
			homeDir,
			deviceName: "test",
			appVersion: "0.0.0-test",
			listProjects: () => [],
			listSessionRecords: () => [],
			getDesktopSettings: minimalSettings,
			updateDesktopSettings: async () => undefined,
			createAdapter: () => storage,
			installExtension: async (source) => {
				if (source === "npm:pi-tracker") {
					installed.add(source);
					return { ok: true };
				}
				if (githubOk) {
					installed.add(source);
					return { ok: true };
				}
				return { ok: false, error: "offline" };
			},
			listExtensions: async () => [...installed].map((source) => ({ source })),
		});
		await manager.initialize();
		await manager.setupMasterKey(PASSWORD);
		await manager.configureProvider({
			provider: "s3",
			config: { endpoint: "https://example.invalid", region: "us-east-1", bucket: "bucket", accessKeyId: "ak", secretAccessKey: "sk" },
		});
		await manager.connectProvider("s3");
		// 全选全局资源（settings.json 在内的 prompts/skills/extensions）
		const tree = await manager.scanSelection();
		const globalNode = tree.projects.find((node) => node.projectId === "__global__");
		const resourceIds = globalNode.resources.filter((resource) => resource.category === "settings").map((resource) => resource.selectionId);
		await manager.updateSelection({ selectedSessionIds: [], selectedResourceIds: resourceIds });
		const pushed = await manager.syncNow();
		assert.equal(pushed.pushed, true);

		// npm:pi-tracker 安装成功；github 声明安装失败 → 记录缺失
		const missing = manager.getStateSnapshot().missingExtensions;
		assert.equal(missing.length, 1);
		assert.equal(missing[0].source, "github:org/repo");
		assert.match(missing[0].error, /offline/);

		// 重试：安装已恢复，缺失清单清空
		githubOk = true;
		const retried = await manager.retryMissingExtensions();
		assert.equal(retried.length, 0);
		assert.equal(manager.getStateSnapshot().missingExtensions.length, 0);
		await manager.dispose();
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});

test("M8: gzip-compressed objects and pi auth sync round-trip", async () => {
	const base = await mkdtemp(join(tmpdir(), "pideck-cloud-mgr-"));
	try {
		const userDataDir = join(base, "userData");
		const home1 = join(base, "home1");
		const home2 = join(base, "home2");
		const agent1 = join(home1, ".pi", "agent");
		const sessions1 = join(agent1, "sessions");
		await mkdir(sessions1, { recursive: true });
		await writeFile(join(sessions1, "session-a.jsonl"), '{"role":"user","content":"hi"}\n', "utf8");
		// 本机密钥配置：默认分类开关开启，应进入加密载荷
		await writeFile(join(agent1, "auth.json"), JSON.stringify({ openai: { type: "api", key: "sk-test-123" } }), "utf8");
		await writeFile(join(agent1, "models.json"), JSON.stringify({ providers: { openai: { models: [{ id: "gpt-5.6" }] } } }), "utf8");

		const storage = new InMemoryStorage();
		const manager1 = new CloudSyncManager({
			userDataDir,
			homeDir: home1,
			deviceName: "dev-1",
			appVersion: "0.0.0-test",
			listProjects: () => [],
			listSessionRecords: () => [],
			getDesktopSettings: minimalSettings,
			updateDesktopSettings: async () => undefined,
			createAdapter: () => storage,
		});
		await manager1.initialize();
		await manager1.setupMasterKey(PASSWORD);
		await manager1.configureProvider({
			provider: "s3",
			config: { endpoint: "https://example.invalid", region: "us-east-1", bucket: "bucket", accessKeyId: "ak", secretAccessKey: "sk" },
		});
		await manager1.connectProvider("s3");
		const tree1 = await manager1.scanSelection();
		await manager1.updateSelection({ selectedSessionIds: [tree1.projects[0].sessions[0].selectionId], selectedResourceIds: [] });
		await manager1.syncNow();

		// 会话对象正文已 gzip + 加密（无 catalog 记录时 sessionId 为稳定 orphan id）
		const sessionKey = [...storage.objects.keys()].find((key) => key.startsWith("pideck-sessions/"));
		assert.ok(sessionKey, "session object should exist");
		const sessionObject = storage.objects.get(sessionKey);
		const sessionFile = JSON.parse(Buffer.from(sessionObject.bytes).toString("utf8"));
		assert.equal(sessionFile.meta.compressed, "gzip");

		// 远端索引包含 pi.auth / pi.models（密文内）
		const indexObject = storage.objects.get("pideck-index.json");
		const remoteIndex = await decryptPayload(JSON.parse(Buffer.from(indexObject.bytes).toString("utf8")), PASSWORD);
		assert.equal(remoteIndex.pi.auth.openai.key, "sk-test-123");
		assert.equal(remoteIndex.pi.models.providers.openai.models[0].id, "gpt-5.6");

		// 设备 2 全新（无本地选择）→ 拉取恢复云端：auth.json / models.json / 会话都落盘
		const manager2 = new CloudSyncManager({
			userDataDir: join(base, "userData2"),
			homeDir: home2,
			deviceName: "dev-2",
			appVersion: "0.0.0-test",
			listProjects: () => [],
			listSessionRecords: () => [],
			getDesktopSettings: minimalSettings,
			updateDesktopSettings: async () => undefined,
			createAdapter: () => storage,
		});
		await manager2.initialize();
		await manager2.setupMasterKey(PASSWORD);
		await manager2.configureProvider({
			provider: "s3",
			config: { endpoint: "https://example.invalid", region: "us-east-1", bucket: "bucket", accessKeyId: "ak", secretAccessKey: "sk" },
		});
		await manager2.connectProvider("s3");
		const pulled = await manager2.syncNow();
		assert.equal(pulled.pulled, true);
		const restoredAuth = JSON.parse(await readFile(join(home2, ".pi", "agent", "auth.json"), "utf8"));
		assert.equal(restoredAuth.openai.key, "sk-test-123");
		const restoredSession = await readFile(join(home2, ".pi", "agent", "sessions", "session-a.jsonl"), "utf8");
		assert.match(restoredSession, /"content":"hi"/);
		await manager1.dispose();
		await manager2.dispose();
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});

test("parseProviderConfigInput accepts the nested shape the UI sends (regression)", async () => {
	const { parseProviderConfigInput } = await import("../src/main/cloudSync/parseProviderConfig.ts");
	// UI 扁平形状（历史上漏包 config）→ 拒绝
	assert.throws(() => parseProviderConfigInput({ provider: "webdav", endpoint: "https://dav.example.com/", authType: "basic", username: "u", password: "p" }), /WebDAV config is invalid/);
	// 正确嵌套形状 → 通过
	const parsed = parseProviderConfigInput({
		provider: "webdav",
		config: { endpoint: "https://dav.example.com/", username: "u", password: "p" },
	});
	assert.equal(parsed.provider, "webdav");
	// authType 缺省 → basic（UI 默认值兜底）
	assert.equal(parsed.config.authType, "basic");
	// S3 嵌套形状
	const s3 = parseProviderConfigInput({
		provider: "s3",
		config: { endpoint: "https://s3.example.com", region: "us-east-1", bucket: "b", accessKeyId: "ak", secretAccessKey: "sk" },
	});
	assert.equal(s3.provider, "s3");
	assert.equal(s3.config.bucket, "b");
});

async function setupPiSettingsSync(t) {
	const dir = await mkdtemp(join(tmpdir(), "pideck-pi-settings-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const homeDir = join(dir, "home");
	const projectPath = join(dir, "project");
	const dirs = { __global__: join(homeDir, ".pi", "agent"), p: join(projectPath, ".pi") };
	const path = (id) => join(dirs[id], "settings.json");
	const initial = { model: "base", theme: "base" };
	for (const id of Object.keys(dirs)) {
		await mkdir(dirs[id], { recursive: true });
		await writeFile(path(id), JSON.stringify(initial));
	}
	const storage = new InMemoryStorage();
	const installs = [];
	const manager = new CloudSyncManager({
		userDataDir: join(dir, "data"),
		homeDir,
		deviceName: "test",
		appVersion: "test",
		listProjects: () => [{ id: "p", name: "project", path: projectPath, lastOpenedAt: 1 }],
		listSessionRecords: () => [],
		getDesktopSettings: minimalSettings,
		updateDesktopSettings: async () => {},
		createAdapter: () => storage,
		listExtensions: async () => [],
		installExtension: async (source) => {
			installs.push(source);
			return { ok: true };
		},
	});
	t.after(() => manager.dispose());
	await manager.initialize();
	await manager.setupMasterKey(PASSWORD);
	await manager.configureProvider({ provider: "s3", config: { endpoint: "https://example.invalid", region: "us-east-1", bucket: "bucket", accessKeyId: "ak", secretAccessKey: "sk" } });
	await manager.connectProvider("s3");
	const tree = await manager.scanSelection();
	const settings = tree.projects.flatMap((p) => p.resources.filter((r) => r.category === "settings"));
	assert.equal(settings.length, 2);
	const select = (ids) => manager.updateSelection({ selectedSessionIds: [], selectedResourceIds: settings.filter((item) => ids.includes(item.projectId)).map((item) => item.selectionId) });
	await select(Object.keys(dirs));
	assert.equal((await manager.syncNow()).pushed, true);
	const key = "pideck-index.json";
	const envelope = () => JSON.parse(Buffer.from(storage.objects.get(key).bytes).toString("utf8"));
	const resources = (index, id) => index.projects.find((p) => p.projectId === id).resources;
	async function updateRemote(changes) {
		const file = envelope();
		const remote = await decryptPayload(file, PASSWORD);
		for (const [id, value] of Object.entries(changes)) {
			const entry = resources(remote, id);
			entry.piSettings = value;
			entry.extensionSources = (value.packages ?? []).map((source) => ({ source, scope: id === "__global__" ? "user" : "project" }));
		}
		const updated = await encryptPayload(remote, PASSWORD, "other", "other", "test", file.meta.version);
		await storage.writeObject(key, Buffer.from(JSON.stringify(updated)));
	}
	const cloud = async (id) => resources(await decryptPayload(envelope(), PASSWORD), id).piSettings;
	const disk = async (id) => JSON.parse(await readFile(path(id), "utf8"));
	return { manager, initial, path, disk, cloud, updateRemote, select, installs };
}

for (const scenario of ["local edit", "unrelated remote edit", "field conflict"]) {
	test(`selected pi settings sync: ${scenario}`, async (t) => {
		const { manager, initial, path, disk, cloud, updateRemote } = await setupPiSettingsSync(t);
		const local = { ...initial, model: "local" };
		await writeFile(path("__global__"), JSON.stringify(local));
		const expectedProject = scenario === "local edit" ? initial : { model: "project-remote" };
		const expectedGlobal = scenario === "field conflict" ? { theme: "remote", model: "local" } : local;
		if (scenario !== "local edit") {
			await updateRemote({ p: expectedProject, ...(scenario === "field conflict" ? { __global__: { theme: "remote", model: "remote" } } : {}) });
		}
		const sync = await manager.syncNow();
		if (scenario === "field conflict") {
			assert.equal(sync.reason, "conflicts");
			assert.deepEqual(await disk("__global__"), local);
			assert.deepEqual(await disk("p"), initial);
			const conflicts = manager.getStateSnapshot().conflicts;
			assert.equal(conflicts.length, 1);
			assert.deepEqual(await manager.resolveConflicts([{ id: conflicts[0].id, choice: "local" }]), { pushed: true, pulled: true });
		} else {
			assert.deepEqual(sync, { pushed: true, pulled: scenario === "unrelated remote edit" });
		}
		assert.deepEqual(await cloud("__global__"), expectedGlobal);
		assert.deepEqual(await cloud("p"), expectedProject);
		assert.deepEqual(await disk("__global__"), expectedGlobal);
		assert.deepEqual(await disk("p"), expectedProject);
		await writeFile(path("__global__"), JSON.stringify({ theme: expectedGlobal.theme, model: expectedGlobal.model }, null, 4));
		assert.equal((await manager.syncNow()).reason, "Already up to date");
	});
}

for (const [selected, unselected] of [
	["p", "__global__"],
	["__global__", "p"],
]) {
	test(`merge and direct pull preserve unselected ${unselected} settings on disk`, async (t) => {
		const { manager, initial, path, disk, cloud, updateRemote, select, installs } = await setupPiSettingsSync(t);
		await select([selected]);
		const privateEdit = JSON.stringify({ model: "only on this device" }, null, 4) + "\n";
		await writeFile(path(unselected), privateEdit);
		await writeFile(path(selected), JSON.stringify({ ...initial, model: "local" }));
		for (const step of ["merge", "pull"]) {
			const remoteOnly = { model: step, packages: ["npm:remote-only"] };
			await updateRemote({ [unselected]: remoteOnly, [selected]: { model: step === "merge" ? "base" : "local", theme: step } });
			assert.deepEqual(await manager.syncNow(), { pushed: step === "merge", pulled: true });
			assert.equal(await readFile(path(unselected), "utf8"), privateEdit);
			assert.deepEqual(await cloud(unselected), remoteOnly);
			assert.deepEqual(await disk(selected), { model: "local", theme: step });
			assert.deepEqual(await cloud(selected), await disk(selected));
			await manager.retryMissingExtensions();
			assert.deepEqual(installs, []);
		}
		assert.equal((await manager.syncNow()).reason, "Already up to date");
	});
}

test("deselecting pi settings while resolving a conflict preserves both local and cloud copies", async (t) => {
	const { manager, initial, path, disk, cloud, updateRemote, select } = await setupPiSettingsSync(t);
	const local = { ...initial, model: "local" };
	const remote = { model: "remote", theme: "remote" };
	await writeFile(path("p"), JSON.stringify(local));
	await updateRemote({ p: remote, __global__: { model: "selected" } });
	assert.equal((await manager.syncNow()).reason, "conflicts");
	const [conflict] = manager.getStateSnapshot().conflicts;
	await select(["__global__"]);
	assert.deepEqual(await manager.resolveConflicts([{ id: conflict.id, choice: "local" }]), { pushed: false, pulled: true });
	assert.deepEqual(await disk("p"), local);
	assert.deepEqual(await cloud("p"), remote);
	assert.deepEqual(await disk("__global__"), { model: "selected" });
});
