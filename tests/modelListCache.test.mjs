import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

import { systemIpcSource } from "./helpers/systemIpcSources.mjs";
import { preloadSource } from "./helpers/preloadSources.mjs";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";
import { mainIpcSource } from "./helpers/mainIpcSources.mjs";
import { agentManagerSource } from "./helpers/agentManagerSources.mjs";
/**
 * 模型列表实时性 v2（--list-models 加速 + 缓存刷新策略）：
 * 1) parsePiListModels 解析表格输出（provider/model/thinking）
 * 2) MODEL_LIST_FAST_ARGS 包含加速参数（offline/no-ext/skills/themes）
 * 3) fetchModelList 读缓存、refreshModelList 强制重取
 * 4) 配置保存（models/auth）后触发后台重取
 * 5) 每次 spawn Agent 前刷新缓存（onBeforeAgentSpawn 钩子）
 * 6) setModel needsRestart 重启引导（保留）
 */

const { parsePiListModels, parseTokenSize, modelsFromPiConfig, isUnknownCliOption, classifyModelListFailure, MODEL_LIST_FAST_ARGS, MODEL_LIST_EXT_ARGS, MODEL_LIST_COMPAT_ARGS } = loadTsCommonJs("src/main/pi/modelListCache.ts");
const preload = preloadSource;
const cacheSource = readFileSync("src/main/pi/modelListCache.ts", "utf8");
const systemIpc = systemIpcSource;
const agentManager = agentManagerSource;
const indexSource = mainIpcSource;
const pickerHost = readFileSync("src/renderer/src/components/session/ComposerPickerHost.tsx", "utf8");
/** 模型/思考域逻辑分两半：读侧目录/档位在 state hook，写侧应用与循环在 controller
 * （选择器与 Ctrl+M/Ctrl+T 快捷键共用同一实现）。 */
const preferenceController = [readFileSync("src/renderer/src/hooks/useSessionPreferenceState.ts", "utf8"), readFileSync("src/renderer/src/hooks/useSessionPreferenceController.ts", "utf8")].join("\n");

test("parsePiListModels parses table with provider/model/thinking", () => {
	const stdout = ["provider  model  context  max-out  thinking  images", "openai    gpt-5   200K     64K      yes       yes", "deepseek  v4-flash 1M     384K      yes       no"].join("\n");
	const models = parsePiListModels(stdout);
	assert.equal(models.length, 2);
	assert.equal(models[0].provider, "openai");
	assert.equal(models[0].id, "gpt-5");
	assert.equal(models[0].name, "gpt-5", "目录兜底名称只保留 id，由展示层统一加 provider");
	assert.equal(models[0].reasoning, true);
	assert.equal(models[1].provider, "deepseek");
	assert.equal(models[1].reasoning, true);
});

test("parsePiListModels keeps provider names containing spaces (regression: grok.weishiair.de copy)", () => {
	// 用户复制 provider 时把名字存成 "grok.weishiair.de copy"（含空格）。旧实现按空格
	// 切分前两列 → provider="grok.weishiair.de"、id="copy"（假模型，真模型 grok-4.6 被吞），
	// 点击假模型报错被分类成「会话已不存在」。修复：从右往左取后 4 列，模型 id 之前的
	// 所有 token 拼回 provider 名。
	const stdout = ["provider  model  context  max-out  thinking  images", "grok.weishiair.de         grok-4.5                  500K     128K     yes       yes", "grok.weishiair.de copy    grok-4.6                  500K     128K     yes       yes"].join("\n");
	const models = parsePiListModels(stdout);
	assert.equal(models.length, 2);
	assert.equal(models[0].provider, "grok.weishiair.de");
	assert.equal(models[0].id, "grok-4.5");
	assert.equal(models[1].provider, "grok.weishiair.de copy");
	assert.equal(models[1].id, "grok-4.6");
	assert.equal(models[1].contextWindow, 500 * 1000);
	assert.equal(models[1].maxTokens, 128 * 1000);
	assert.equal(models[1].reasoning, true);
	assert.equal(models[1].images, true);
});

test("parsePiListModels captures context/maxTokens/images columns", () => {
	const stdout = [
		"provider                  model                         context  max-out  thinking  images",
		"商汤                        deepseek-v4-flash             1M       65.5K    yes       no",
		"智谱                        glm-4v-flash                  128K     4.1K     no        yes",
		"https://open.mwy.asia     gpt-5.6-luna                  272K     128K     yes       yes",
	].join("\n");
	const models = parsePiListModels(stdout);
	assert.equal(models.length, 3);
	// 中文 provider 与 1M context
	assert.equal(models[0].provider, "商汤");
	assert.equal(models[0].id, "deepseek-v4-flash");
	assert.equal(models[0].contextWindow, 1000 * 1000);
	assert.equal(models[0].maxTokens, Math.round(65.5 * 1000));
	assert.equal(models[0].reasoning, true);
	assert.equal(models[0].images, false);
	// 4.1K max-out 与 images=yes
	assert.equal(models[1].provider, "智谱");
	assert.equal(models[1].id, "glm-4v-flash");
	assert.equal(models[1].contextWindow, 128 * 1000);
	assert.equal(models[1].maxTokens, Math.round(4.1 * 1000));
	assert.equal(models[1].images, true);
	assert.equal(models[1].reasoning, false);
	// URL provider（自定义网关）不受影响
	assert.equal(models[2].provider, "https://open.mwy.asia");
	assert.equal(models[2].id, "gpt-5.6-luna");
	assert.equal(models[2].contextWindow, 272 * 1000);
	assert.equal(models[2].images, true);
});

test("parsePiListModels still works when older pi omits the header row", () => {
	const stdout = "openai    gpt-4o   128K     16K      no        yes\n";
	const models = parsePiListModels(stdout);
	assert.equal(models.length, 1);
	assert.equal(models[0].provider, "openai");
	assert.equal(models[0].id, "gpt-4o");
	assert.equal(models[0].images, true);
});

test("parsePiListModels ignores unknown-option banners mixed into stdout", () => {
	const stdout = ["error: unknown option '--offline'", "provider  model  thinking", "openai    gpt-4o  no"].join("\n");
	const models = parsePiListModels(stdout);
	assert.equal(models.length, 1);
	assert.equal(models[0].id, "gpt-4o");
});

test("parseTokenSize handles M/K/plain and rejects garbage", () => {
	// pi 的 formatTokenCount 用 1000 进制（"1M"→1000000，"65.5K"→65500），解析必须对齐。
	assert.equal(parseTokenSize("1M"), 1000 * 1000);
	assert.equal(parseTokenSize("65.5K"), Math.round(65.5 * 1000));
	assert.equal(parseTokenSize("200K"), 200 * 1000);
	assert.equal(parseTokenSize("4096"), 4096);
	assert.equal(parseTokenSize(""), undefined);
	assert.equal(parseTokenSize("abc"), undefined);
	assert.equal(parseTokenSize("-"), undefined);
});

test("MODEL_LIST_EXT_ARGS 走带扩展优先（#181），FAST_ARGS 仅作降级", () => {
	// 第一档（带扩展）必须不带 --no-extensions：扩展 registerProvider 贡献的模型
	// 要能进入选择器（与 CLI 一致）；--no-extensions 只保留在降级档 FAST_ARGS。
	assert.ok(MODEL_LIST_EXT_ARGS.includes("--list-models"));
	assert.ok(MODEL_LIST_EXT_ARGS.includes("--offline"));
	assert.ok(!MODEL_LIST_EXT_ARGS.includes("--no-extensions"));
	assert.ok(MODEL_LIST_EXT_ARGS.includes("--no-skills"));
	assert.ok(MODEL_LIST_EXT_ARGS.includes("--no-themes"));
	// 降级档：第一档因坏扩展失败时的无扩展重试集。
	assert.ok(MODEL_LIST_FAST_ARGS.includes("--no-extensions"));
	assert.ok(MODEL_LIST_FAST_ARGS.includes("--no-skills"));
	assert.ok(MODEL_LIST_FAST_ARGS.includes("--no-themes"));
	assert.equal(MODEL_LIST_COMPAT_ARGS.join(","), "--list-models");
});

test("isUnknownCliOption detects older pi flag rejections", () => {
	assert.equal(isUnknownCliOption("error: unknown option '--offline'"), true);
	assert.equal(isUnknownCliOption("Unknown option: --no-themes"), true);
	assert.equal(isUnknownCliOption("pi: command not found"), false);
});

test("modelsFromPiConfig flattens settings-page models.json", () => {
	const models = modelsFromPiConfig({
		providers: {
			deepseek: {
				models: [{ id: "v4-flash", name: "Flash", reasoning: true, contextWindow: 1_000_000, input: ["text"] }, { id: "bad" }],
			},
			openai: {
				models: [{ id: "gpt-4o", input: ["text", "image"] }],
			},
		},
	});
	assert.equal(models.length, 3);
	assert.equal(models[0].provider, "deepseek");
	assert.equal(models[0].name, "Flash");
	assert.equal(models[0].reasoning, true);
	assert.equal(models[2].provider, "openai");
	assert.equal(models[2].name, "gpt-4o");
	assert.equal(models[2].images, true);
	assert.equal(modelsFromPiConfig({ providers: {} }).length, 0);
});

test("modelsFromPiConfig 跳过 type: image / classifier 条目（与 pi --list-models 的 chat-only 同口径）", () => {
	const models = modelsFromPiConfig({
		providers: {
			home: {
				models: [{ id: "shared" }, { id: "shared", type: "classifier", api: "typesafe-system-one", contextWindow: 32768 }, { id: "img-1", type: "image", api: "pi-image", output: ["image"] }, { id: "chat-explicit", type: "chat" }],
			},
		},
	});
	assert.deepEqual([...models.map((model) => model.id)], ["shared", "chat-explicit"]);
});

test("modelsFromPiConfig derives thinking levels from thinkingLevelMap (#545)", () => {
	// CLI 失败时这份兜底列表是唯一来源：没有 thinkingLevels，选择器就不裁剪，
	// 旧档位（xhigh/max）会一路写进会话记录，底栏显示与 pi 收敛后的实际档位不一致。
	const models = modelsFromPiConfig({
		providers: {
			custom: {
				models: [{ id: "with-xhigh", reasoning: true, thinkingLevelMap: { xhigh: "xhigh" } }, { id: "no-xhigh", reasoning: true, thinkingLevelMap: { xhigh: null, max: null } }, { id: "plain" }],
			},
		},
	});
	const byId = Object.fromEntries(models.map((model) => [model.id, model]));
	// 沙箱数组/对象的原型来自另一个 realm：比较前铺成本域的普通结构。
	assert.deepEqual([...byId["with-xhigh"].thinkingLevels], ["off", "minimal", "low", "medium", "high", "xhigh"]);
	assert.deepEqual([...byId["no-xhigh"].thinkingLevels], ["off", "minimal", "low", "medium", "high"]);
	assert.deepEqual([...byId["plain"].thinkingLevels], ["off"], "非推理模型只有 off");
	assert.deepEqual({ ...byId["with-xhigh"].thinkingLevelMap }, { xhigh: "xhigh" }, "映射原样保留给配置补全");
});

test("fetchModelList caches non-empty results and refreshModelList bypasses that cache", async () => {
	const calls = [];
	const cache = loadTsCommonJs("src/main/pi/modelListCache.ts", {
		stubs: {
			"node:child_process": {
				execFile: (_command, _args, _options, callback) => calls.push(callback),
			},
		},
	});
	const locator = {
		resolveCommand: () => "pi",
		createInvocation: (command, args) => ({ command, args }),
		createProcessEnv: () => ({}),
	};
	const settings = { get: () => ({}) };
	const finish = (callback, id) => callback(null, `custom ${id} 128K 4K no no`, "");
	const first = cache.fetchModelList(locator, settings);
	await new Promise((resolve) => setImmediate(resolve));
	finish(calls[0], "cached");
	assert.equal((await first)[0].id, "cached");
	assert.equal((await cache.fetchModelList(locator, settings))[0].id, "cached");
	assert.equal(calls.length, 1);
	const refreshed = cache.refreshModelList(locator, settings);
	await new Promise((resolve) => setImmediate(resolve));
	finish(calls[1], "refreshed");
	assert.equal((await refreshed)[0].id, "refreshed");
	assert.equal(calls.length, 2);
});

test("config save (models/auth) refreshes capability and CLI fallback caches", () => {
	assert.match(systemIpc, /const refreshPiModelCatalogs = async/);
	assert.match(systemIpc, /modelCapabilityCache\.refresh\(\)/);
	assert.match(systemIpc, /invalidateModelListCache\(\)/);
	assert.match(systemIpc, /refreshModelList\(piLocator, settingsStore, configManager\)/);
	// auth 保存同样触发（auth 决定可用模型过滤）
	assert.match(systemIpc, /configSaveAuth/);
});

test("agent spawn ensures the shared capability snapshot instead of reforking per picker", () => {
	// AgentManager 构造注入 onBeforeAgentSpawn
	assert.match(agentManager, /onBeforeAgentSpawn/);
	// createUnlocked spawn 前调用
	assert.match(agentManager, /this\.onBeforeAgentSpawn\?\.\(\)/);
	// index.ts 装配时只 ensure；旧 Pi 才回退 CLI refresh。
	assert.match(indexSource, /piModelCapabilityCache\?\.ensure\(\)/);
	assert.match(indexSource, /snapshot \? undefined : refreshModelList/);
});

test("startup prefetch hydrates capabilities after WSL configuration", () => {
	// 链式调用可能被格式化拆行：容忍 syncWslConfig() 与 .then 之间的换行。
	assert.match(indexSource, /syncWslConfig\(\)\s*\.?\s*then\(async \(\) =>/);
	assert.match(indexSource, /piModelCapabilityCache\?\.watchConfigDirectory\(\)/);
	assert.match(indexSource, /await piModelCapabilityCache\?\.ensure\(\)/);
	// 启动 prefetch 链必须异步水合，不得用同步 getCachedModelList() 顶替；
	// getCachedModelList 允许出现在新会话预选路径（05fe4f3ef 有意引入），
	// 所以只锁 prefetch 片段而不是整个文件。
	const prefetchBlock = indexSource.match(/void syncWslConfig\(\)[\s\S]*?watchConfigDirectory\(\);/)?.[0] ?? "";
	assert.ok(prefetchBlock.length > 100, "prefetch block not found in index.ts");
	assert.doesNotMatch(prefetchBlock, /getCachedModelList\(\)/);
});

test("older pi unknown-option and empty CLI fall back to local models.json", () => {
	assert.match(cacheSource, /MODEL_LIST_COMPAT_ARGS/);
	assert.match(cacheSource, /isUnknownCliOption/);
	assert.match(cacheSource, /loadModelsFromLocalConfig/);
	assert.match(systemIpc, /fetchModelList\(piLocator, settingsStore, configManager\)/);
});

test("AgentManager.setModel detects Model not found with local model present", () => {
	assert.match(agentManager, /model not found/i);
	assert.match(agentManager, /needsRestart = true/);
	assert.match(agentManager, /localModelsContains/);
	assert.match(agentManager, /getModelsConfig\(\)/);
});

test("renderer picker flow shows restart confirm on needsRestart", () => {
	assert.match(preferenceController, /needsRestart/);
	assert.match(pickerHost, /ConfirmDialog/);
	// 确认后必须走统一重启入口（restartActiveAgent），才能点亮 SessionView overlay；
	// 禁止选择器自己调 restartRuntime（那条路径不置 restartingAgentId）。
	assert.match(preferenceController, /restartActiveAgent/);
	assert.doesNotMatch(preferenceController, /desktopApi\.sessions\.restartRuntime/);
	assert.doesNotMatch(pickerHost, /desktopApi\.sessions\.restartRuntime/);
	// 确认时先写会话记录再重启：setRuntimeModel 失败路径不再写 catalog。
	assert.match(preferenceController, /updateRecord\(sessionId, \{[\s\S]*?model:\s*\{\s*provider:\s*intent\.provider,\s*modelId:\s*intent\.modelId,\s*modelName:\s*intent\.modelName/);
	assert.match(pickerHost, /modelRestartTitle/);
	assert.match(pickerHost, /modelRestartBody/);
});

test("picker flow loads models on welcome page (no record)", () => {
	// 欢迎页/未启动 Agent 时 record 为 undefined，模型列表也必须加载：
	// 加载逻辑收敛到 useBackendModelCatalog（listModels 是全量的，不依赖 projectId），
	// enabled 由「选择器打开 / 快捷键首次按下武装」驱动；Pi/DSH 思考选择器都要加载，
	// 以便 Pi 欢迎页读取 startup capability snapshot、DSH 按 reasoningEfforts 过滤。
	const hook = readFileSync("src/renderer/src/hooks/useBackendModelCatalog.ts", "utf8");
	assert.match(pickerHost, /pickerOpen: props\.picker === "model" \|\| props\.picker === "thinking"/);
	// 目录刻意懒加载：Ctrl+M/Ctrl+T 首次按下才武装（cycleArmed），避免每个会话栏开机就拉一次；
	// 未启动的会话（引导页/草稿）例外——底栏要在打开选择器前就拿到当前模型能力（#545）。
	assert.match(preferenceController, /const catalogEnabled = options\.pickerOpen \|\| options\.cycleArmed \|\| !record \|\| record\.status === "draft"/);
	assert.match(preferenceController, /useBackendModelCatalog\(\{[\s\S]*?enabled: catalogEnabled/);
	// 后端分支收敛在 hook 内：DSH 走 host 目录，pi 走诊断报告通道（含失败原因分类）
	// pi 目录按会话取（sessions:list-models，主进程分流远端/本机），DSH 仍走 host 目录
	assert.match(hook, /desktopApi\.sessions\.listModels\(options\.sessionId, force, options\.projectId\)/);
	assert.match(hook, /desktopApi\.sessions\.listDshModels\(\)/);
	assert.match(hook, /options\.backend === "dsh"/);
});

test("welcome page explicit model/thinking selections persist and are promoted into the first session", () => {
	const picker = preferenceController;
	const components = readFileSync("src/renderer/src/components/session/ComposerComponents.tsx", "utf8");
	const app = rendererAppSource;
	const actions = readFileSync("src/renderer/src/hooks/useSessionActions.ts", "utf8");
	const bootstrap = readFileSync("src/renderer/src/utils/chatSessionBootstrap.ts", "utf8");
	// 无 record 的引导页仍是一个可交互 composer：用户点选必须覆盖静态默认值，
	// 并同时贯通「选择后立即显示」与「首次发送创建真实会话」两条链路。
	// setItem 的 key 实参可能被格式化换行：容忍 ( 与 key 之间的空白。
	// 模型偏好按后端写到各自的键（issue #253）：DSH 的 route 名不能进 pi 的偏好。
	assert.match(picker, /localStorage\.setItem\(\s*isDshSession \? WELCOME_DSH_MODEL_KEY : WELCOME_MODEL_KEY/);
	assert.match(picker, /localStorage\.setItem\(WELCOME_THINKING_KEY, level\)/);
	// 思考展示直接消费唯一偏好 owner；底栏不再自己计算另一份默认值。
	assert.match(pickerHost, /current=\{preference\.currentThinkingLevel\}/);
	assert.match(components, /thinkingControl=\{props\.thinkingControl\}/);
	assert.match(picker, /readWelcomeThinkingPreference\(\)\?\.thinkingLevel/);
	// 每模型默认插在显式点选与全局默认之间，必须按当前展示的模型查表。
	assert.match(picker, /modelThinkingLevelOfMap\(\s*options\.modelThinkingLevels,\s*resolvedLiveModel\.provider,\s*resolvedLiveModel\.modelId\s*\)/);
	assert.match(picker, /fallback:\s*welcomeThinking\s*\?\?\s*perModelThinkingDefault\s*\?\?\s*options\.defaultThinkingLevel\s*\?\?\s*currentModelEntry\?\.defaultEffort/);
	assert.match(app, /const welcomeThinking = draftBackend === "acp" \? undefined : readWelcomeThinkingPreference\(\)\?\.thinkingLevel/);
	// ACP 的模型/思考由 agent CLI 自持，不得把 pi 的 welcome 偏好写进 ACP 草稿（8899a3bc5）。
	assert.doesNotMatch(app, /draftBackend === "acp" \? readWelcome(Thinking|Model)Preference/);
	assert.match(app, /buildPendingAgentDraftPrefs\(\{[\s\S]*?welcomeThinking[\s\S]*?\}\)/);
	assert.match(app, /draftPrefs\.thinkingLevel \? \{ thinkingLevel: draftPrefs\.thinkingLevel \} : \{\}/);
	// 通用新建会话 action 只接收调用方显式 preferences，不应暗中读取欢迎页 localStorage。
	assert.doesNotMatch(actions, /readWelcomeModelPreference\(\)|readWelcomeThinkingPreference\(\)/);
	assert.match(bootstrap, /readWelcomeModelPreference/);
	assert.match(bootstrap, /readWelcomeThinkingPreference/);
});

test("classifyModelListFailure: pi not installed is the most actionable reason", () => {
	const { reason, detail } = classifyModelListFailure({
		cliError: new Error("spawn pi ENOENT"),
		configDiagnostic: null,
		piInstalled: false,
		version: null,
	});
	assert.equal(reason, "pi-not-found");
	assert.match(detail, /pi/i);
});

test("classifyModelListFailure: malformed models.json reports config-invalid with position", () => {
	const { reason, detail } = classifyModelListFailure({
		cliError: null,
		configDiagnostic: {
			fileName: "models.json",
			message: "Unexpected token }",
			line: 4,
			column: 2,
		},
		piInstalled: true,
		version: "1.2.3",
	});
	assert.equal(reason, "config-invalid");
	assert.match(detail, /models\.json parse failed at line 4:2/);
});

test("classifyModelListFailure: unknown option on --list-models means pi too old", () => {
	const { reason, detail } = classifyModelListFailure({
		cliError: new Error("error: unknown option '--list-models'"),
		configDiagnostic: null,
		piInstalled: true,
		version: "0.5.0",
	});
	assert.equal(reason, "version-too-old");
	assert.match(detail, /pi 0\.5\.0 rejects --list-models/);
});

test("classifyModelListFailure: auth/json keywords in CLI stderr classify as config-invalid", () => {
	const { reason } = classifyModelListFailure({
		cliError: new Error("failed to parse auth.json"),
		configDiagnostic: null,
		piInstalled: true,
		version: "1.2.3",
	});
	assert.equal(reason, "config-invalid");
});

test("classifyModelListFailure: other CLI errors stay cli-failed", () => {
	const { reason } = classifyModelListFailure({
		cliError: new Error("exit code 1"),
		configDiagnostic: null,
		piInstalled: true,
		version: "1.2.3",
	});
	assert.equal(reason, "cli-failed");
});

test("classifyModelListFailure: healthy pi + valid config with no models is empty", () => {
	const { reason, detail } = classifyModelListFailure({
		cliError: null,
		configDiagnostic: null,
		piInstalled: true,
		version: "1.2.3",
	});
	assert.equal(reason, "empty");
	assert.match(detail, /no models/);
});

test("model list report channel: manual refresh reruns list models with failure classification", () => {
	// 主进程：新通道走 resolveModelListReport（force 绕过缓存；空列表分类失败原因）
	assert.match(systemIpc, /projectsListModelsReport/);
	assert.match(systemIpc, /resolveModelListReport\(/);
	assert.match(systemIpc, /Model list report resolved/);
	assert.match(cacheSource, /export async function resolveModelListReport/);
	assert.match(cacheSource, /export function classifyModelListFailure/);
	assert.match(cacheSource, /piLocator\.check\(/);
	// 共享通道集中定义
	assert.match(readFileSync("src/shared/ipc.ts", "utf8"), /projectsListModelsReport: "projects:list-models-report"/);
	// preload 暴露最小 API（不带业务逻辑）
	assert.match(preload, /listModelsReport: \(projectId\?: string, force\?: boolean\)/);
	// 旧通道（数组）保持不动：其他消费方（vision bridge/git models/代理测试）不受影响
	const plainSection = systemIpc.slice(systemIpc.indexOf("projectsListModels,"), systemIpc.indexOf("projectsListModelsReport"));
	assert.doesNotMatch(plainSection, /force/);
});

test("save models verification excludes config-fallback (empty name proven via local read)", () => {
	// 保存后验证不能把 config-fallback 当成“pi 已加载模型”：CLI 空时回退本地 models.json
	// 会把空 name 自动补成 `${provider}/${id}`，看似列表非空实则是假绿灯。
	// （2026-09 保存链路重构：fork pi 的验证移到后台 verifyModelsAfterSave，即时反馈
	// 改为解析刚写入的 models.json；config-fallback 排除规则不变，只是搬了位置。）
	assert.match(systemIpc, /report\.source !== "config-fallback"/);
	assert.match(systemIpc, /report\.source === "config-fallback" \? "config-fallback" : report\.reason/);
	// 归一化侧同步根治：空 name 在写盘前被剥离，不再产出非法 models.json。
	assert.match(readFileSync("src/main/config/ConfigManager.ts", "utf8"), /normalized\.name\.length === 0/);
});

test("save models returns instantly (no pi fork on the save path) and verifies in background", () => {
	// 保存 handler 必须即时返回：fork 真实 pi 的验证（本机实测 ~17-21s）不允许
	// 阻塞保存动作。即时反馈 = modelsFromPiConfig 解析刚写入的配置（纯函数，0 fork）；
	// 完整验证在 verifyModelsAfterSave 里后台跑完，经 config:models-verify-result 推送。
	const handlerStart = systemIpc.indexOf("ipcChannels.configSaveModels");
	const handlerEnd = systemIpc.indexOf("ipcChannels.configSaveAuth", handlerStart);
	assert.ok(handlerStart >= 0 && handlerEnd > handlerStart, "save handlers must exist");
	const handler = systemIpc.slice(handlerStart, handlerEnd);
	assert.match(handler, /modelsFromPiConfig\(data\)/);
	assert.doesNotMatch(handler, /resolveModelListReport/);
	// 后台验证单独成函数：走 force 报告 + retryOnEmpty:false（刚保存完环境是热的，
	// CLI 空表是真实信号，重试只会多 fork 一次），失败才推送渲染层。
	const verifyStart = systemIpc.indexOf("const verifyModelsAfterSave");
	assert.ok(verifyStart >= 0, "background verify function must exist");
	// 函数体内有多个 `};`，截到下一个 ipcMain.handle 注册处保证覆盖整个函数体。
	const handleAfterVerify = systemIpc.indexOf("ipcMain.handle(", verifyStart);
	assert.ok(handleAfterVerify > verifyStart);
	const verify = systemIpc.slice(verifyStart, handleAfterVerify);
	assert.match(verify, /resolveModelListReport\(piLocator, settingsStore, configManager, true, \{ retryOnEmpty: false \}\)/);
	assert.match(verify, /configModelsVerifyResult/);
	// 成功静默：只有失败才发事件，避免每次保存都弹 toast。
	assert.match(verify, /if \(!payload\.ok\)/);
	// 通道集中定义 + preload 暴露订阅（返回 unsubscribe）。
	assert.match(readFileSync("src/shared/ipc.ts", "utf8"), /configModelsVerifyResult: "config:models-verify-result"/);
	const preloadSource = preload;
	assert.match(preloadSource, /onModelsVerifyResult: \(callback: \(payload: ModelsVerifyResult\) => void\) =>/);
	assert.match(preloadSource, /subscribe<ModelsVerifyResult>\(ipcChannels\.configModelsVerifyResult, callback\)/);
});

test("model picker wires manual refresh + failure guide", () => {
	const hook = readFileSync("src/renderer/src/hooks/useBackendModelCatalog.ts", "utf8");
	const pickerHost = readFileSync("src/renderer/src/components/session/ComposerPickerHost.tsx", "utf8");
	const components = readFileSync("src/renderer/src/components/session/ComposerComponents.tsx", "utf8");
	// 数据源切到会话级报告通道；reload(true) = 手动刷新（绕过缓存重新 fork）
	assert.match(hook, /desktopApi\.sessions\.listModels\(options\.sessionId, force, options\.projectId\)/);
	assert.match(hook, /reload: load/);
	assert.match(hook, /refreshing/);
	// 选择器把报告/刷新状态传给 ModelPicker
	assert.match(pickerHost, /report=\{preference\.report\}/);
	assert.match(pickerHost, /refreshing=\{preference\.refreshing\}/);
	assert.match(pickerHost, /onRefresh=\{\(\) => preference\.reloadCatalog\(true\)\}/);
	// 标题栏刷新按钮 + 空列表原因引导（版本过低/配置损坏/pi 未安装等）
	assert.match(components, /app\.modelPickerRefresh/);
	assert.match(components, /ModelListStatusGuide/);
	assert.match(components, /app\.modelListFailVersionTooOld/);
	assert.match(components, /app\.modelListFailConfigInvalid/);
	assert.match(components, /app\.modelListFailPiNotFound/);
});
