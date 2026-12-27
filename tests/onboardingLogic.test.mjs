import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { resolveOnboardingLaunchPlan, listConfiguredProviderNames, computeOnboardingInstallProgress, mergeAuthKeyEntry, mergeModelProviderEntry, mergeModelProviderIntoRaw, coerceAuthFile, listModelProviderNames, deriveRelayProviderName, pickRecommendedFetchedModels } =
	loadTsCommonJs("src/renderer/src/utils/onboardingLogic.ts");

test("resolveOnboardingLaunchPlan: 老用户已有引擎且已有供应商时静默跳过", () => {
	const plan = resolveOnboardingLaunchPlan({
		piInstalled: true,
		dshInstalled: false,
		configuredProviders: ["deepseek"],
		alreadyCompleted: false,
	});
	assert.equal(plan.shouldOpen, false);
	assert.equal(plan.envReady, true);
	assert.equal(plan.providerReady, true);
});

test("resolveOnboardingLaunchPlan: 已有 Pi 但无供应商时直达第 3 步配置模型", () => {
	const plan = resolveOnboardingLaunchPlan({
		piInstalled: true,
		dshInstalled: false,
		configuredProviders: [],
		alreadyCompleted: false,
	});
	assert.equal(plan.shouldOpen, true);
	assert.equal(plan.initialStep, 2);
	assert.equal(plan.recommendedEngine, "pi");
});

test("resolveOnboardingLaunchPlan: 全新机器无引擎无供应商时从第 1 步欢迎页开始", () => {
	const plan = resolveOnboardingLaunchPlan({
		piInstalled: false,
		dshInstalled: false,
		configuredProviders: [],
		alreadyCompleted: false,
	});
	assert.equal(plan.shouldOpen, true);
	assert.equal(plan.initialStep, 0);
});

test("resolveOnboardingLaunchPlan: 手动重开忽略 alreadyCompleted 并尊重 requestedStep", () => {
	const plan = resolveOnboardingLaunchPlan({
		piInstalled: true,
		dshInstalled: true,
		configuredProviders: ["tokendance"],
		alreadyCompleted: true,
		manual: true,
		requestedStep: 1,
	});
	assert.equal(plan.shouldOpen, true);
	assert.equal(plan.initialStep, 1);
});

test("listConfiguredProviderNames: 合并 auth.json 与 models.json 有效条目并忽略空凭据", () => {
	const names = listConfiguredProviderNames(
		{
			deepseek: { type: "api_key", key: "sk-real" },
			empty: { type: "api_key", key: "   " },
			anthropic: { type: "oauth", access: "tok" },
		},
		{
			providers: {
				tokendance: { baseUrl: "https://tokendance.space/gateway/v1", apiKey: "sk-td", models: [{ id: "m1" }] },
				hollow: { models: [] },
			},
		},
	);
	assert.deepEqual([...names].sort(), ["anthropic", "deepseek", "tokendance"]);
});

test("computeOnboardingInstallProgress: 实时字节进度平滑映射到阶段 1 与字节文本", () => {
	const mid = computeOnboardingInstallProgress({
		installing: true,
		installed: false,
		activeStep: "node",
		completedSteps: [],
		liveEvent: {
			scope: "node",
			stage: "download",
			receivedBytes: 15 * 1024 * 1024,
			totalBytes: 30 * 1024 * 1024,
		},
	});
	assert.equal(mid.phase, 1);
	assert.equal(mid.percent, 30);
	assert.equal(mid.bytesText, "15.0 MB / 30.0 MB");

	const piPhase = computeOnboardingInstallProgress({
		installing: true,
		installed: false,
		activeStep: "pi",
		completedSteps: ["node", "npm"],
		liveEvent: { scope: "pi", stage: "install", percent: 82 },
	});
	assert.equal(piPhase.phase, 2);
	assert.equal(piPhase.percent, 82);

	const done = computeOnboardingInstallProgress({
		installing: false,
		installed: true,
		activeStep: null,
		completedSteps: ["node", "npm", "pi", "recheck"],
		liveEvent: null,
	});
	assert.equal(done.phase, 4);
	assert.equal(done.percent, 100);
});

test("mergeAuthKeyEntry 与 mergeModelProviderEntry: 安全合并且不丢失原有供应商", () => {
	const auth = mergeAuthKeyEntry({ openai: { type: "api_key", key: "old-k" } }, "deepseek", "  sk-ds  ");
	assert.equal(auth.openai.key, "old-k");
	assert.equal(auth.deepseek.type, "api_key");
	assert.equal(auth.deepseek.key, "sk-ds");

	const models = mergeModelProviderEntry({ providers: { existing: { baseUrl: "https://a.test/v1", models: [{ id: "m0" }] } } }, "my-relay", { baseUrl: "https://relay.test/v1", api: "openai-completions", apiKey: "sk-1", models: [{ id: "claude-sonnet-4" }] });
	assert.ok(models.providers.existing);
	assert.equal(models.providers["my-relay"].baseUrl, "https://relay.test/v1");
});

test("deriveRelayProviderName: 剥离通用前缀与 TLD 并自动规避重名", () => {
	assert.equal(deriveRelayProviderName("https://api.my-relay.dev/v1", []), "my-relay");
	assert.equal(deriveRelayProviderName("https://api.my-relay.dev/v1", ["my-relay"]), "my-relay-2");
	assert.equal(deriveRelayProviderName("not a url", []), "custom-relay");
});

test("mergeModelProviderIntoRaw 与 coerceAuthFile: 保留原始未知字段与已有供应商", () => {
	const raw = {
		customTop: true,
		providers: {
			existing: { baseUrl: "https://a.test/v1", models: [{ id: "m0" }], compat: { supportsStore: false }, headers: { "X-Test": "1" } },
		},
	};
	const merged = mergeModelProviderIntoRaw(raw, "my-relay", {
		baseUrl: "https://relay.test/v1",
		api: "openai-completions",
		apiKey: "sk-1",
		models: [{ id: "claude-sonnet-4" }],
	});
	assert.equal(merged.customTop, true);
	const providers = merged.providers;
	assert.equal(providers.existing.compat.supportsStore, false);
	assert.equal(providers.existing.headers["X-Test"], "1");
	assert.equal(providers["my-relay"].baseUrl, "https://relay.test/v1");
	assert.deepEqual([...listModelProviderNames(merged)], ["existing", "my-relay"]);

	const auth = coerceAuthFile({
		openai: { type: "api_key", key: "old-k", accountId: "acct-1", extra: { nested: true } },
	});
	const nextAuth = mergeAuthKeyEntry(auth, "deepseek", "sk-ds");
	assert.equal(nextAuth.openai.accountId, "acct-1");
	assert.equal(nextAuth.openai.extra.nested, true);
	assert.equal(nextAuth.deepseek.key, "sk-ds");
});

test("pickRecommendedFetchedModels: 过滤非聊天模型并优先挑选主流编程模型", () => {
	const picked = pickRecommendedFetchedModels([{ id: "text-embedding-3-large" }, { id: "whisper-1" }, { id: "random-small-model" }, { id: "claude-sonnet-4-6" }, { id: "gpt-5.4" }, { id: "deepseek-chat" }, { id: "gemini-2.5-pro" }], 3);
	assert.deepEqual([...picked], ["claude-sonnet-4-6", "gpt-5.4", "deepseek-chat"]);
});
