import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const require = createRequire(import.meta.url);

function loadConfigManager() {
	let content;
	const writes = [];
	const source = readFileSync("src/main/config/ConfigManager.ts", "utf8");
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
		},
	});
	const sandbox = {
		AbortController,
		clearTimeout,
		exports: {},
		process: { ...process, platform: "win32" },
		setTimeout,
		require: (id) => {
			if (id === "node:fs/promises") {
				return {
					mkdir: async () => {},
					readFile: async () => {
						if (content == null) throw new Error("ENOENT");
						return content;
					},
					writeFile: async (filePath, nextContent) => {
						content = nextContent;
						writes.push({ filePath, content: nextContent });
					},
				};
			}
			if (id === "node:path") return path.win32;
			if (id === "node:os") return { homedir: () => "C:\\Users\\tester" };
			if (id === "electron") return { net: {} };
			if (id === "./baseUrlPath") {
				return {
					ensureOpenAiVersionPath: (value) => value,
					needsSessionBaseUrlVersionHint: () => false,
					suggestNormalizedBaseUrl: () => null,
				};
			}
			if (id === "../../shared/i18n/mainProcessCopy") return { mainProcessT: () => "" };
			// 模型列表分页（ConfigManager.fetchProviderModels 的唯一出口）；trust 测试不拉模型列表，
			// 真模块内部是无扩展名相对导入，落到底部兜底 require 会被 Node ESM 判 MODULE_NOT_FOUND。
			if (id === "./providerModelPagination") return { fetchProviderModelListing: assert.fail };
			if (id === "./parseProviderModels") return { parseProviderModelsResponse: () => [] };
			if (id === "./providerMigration") {
				return { isSafeProviderName: () => true };
			}
			// 配置写盘留痕（ConfigManager.writeJsonFile 调 getAppLogger()?.info）；trust 测试不关心日志，未安装 logger 时返回 undefined。
			if (id === "../logging/sharedLogger") {
				return { getAppLogger: () => undefined };
			}
			if (id === "./tokendanceAttribution") {
				// saveModelsConfig 会调用归因兜底（仅依赖纯常量，无副作用），加载真实实现避免原生 require 找不到 .ts
				return loadTsCommonJs("src/main/config/tokendanceAttribution.ts");
			}
			// 用量探针传输层抽取（6d9e2294）后新增的依赖；trust 测试不调用用量探测，空实现即可
			// Sub2API 面板余额会话（dev 新增 ConfigManager 依赖）：trust 测试不触达用量探测链，
			// 空实现足够；缺这一条时 require 会回落到以 tests/ 为基准解析 .ts 而报 MODULE_NOT_FOUND。
			if (id === "./sub2apiPanelSession") {
				return { fetchSub2ApiPanelBalanceWithRefresh: async () => ({ ok: false }) };
			}
			if (id === "./usageProbeTransport") {
				return {
					usageProbeRequest: async () => {
						throw new Error("stub");
					},
				};
			}
			// dshUsageEndpoint 读 profile 快照；trust 测试只信 trust.json，DSH 用量分支不触达
			if (id === "../dsh/dshProfileSettings") {
				return { readDshSettingsSnapshot: () => undefined };
			}
			if (id === "./userUsageProbes") {
				return {
					loadUserUsageProbes: async () => [],
					loadUsageProbeSettings: async () => ({ errors: [] }),
				};
			}
			if (id === "../modelHttp/request") {
				// 统一模型 HTTP 层（src/main/modelHttp/request.ts）：trust 测试不触达模型列表拉取，空实现即可。
				// 不 stub 会落到底部兜底 require，而它内部是无扩展名相对导入，会被 Node ESM 解析判 MODULE_NOT_FOUND。
				return { modelHttpRequest: async () => ({ error: "network", detail: "stub" }) };
			}
			if (id === "./providerUsageResolver") {
				return { resolveProviderUsageEndpoint: async () => ({ provider: "", matched: false }) };
			}
			if (id === "./usageProbeTemplates") {
				return {
					buildDeclarativeUsageProbeTemplate: () => ({ error: "stub" }),
					USAGE_PROBE_CATEGORY_BY_TEMPLATE_ID: {},
				};
			}
			if (id === "../pi/piAiBuiltinCatalog") {
				return { getPiAiCatalogIndex: () => ({}) };
			}
			if (id === "./mcpConfig") {
				return {
					loadMcpConfigSnapshot: () => null,
					mcpDocsUrl: "",
					probeMcpServer: async () => ({ ok: false }),
					validateMcpConfigFile: () => undefined,
				};
			}
			if (id === "./providerUsageProbe") {
				return {
					candidateApplies: () => false,
					parseUsageResponseBody: () => null,
					USAGE_PROBE_CANDIDATES: [],
					usageProbeUrls: () => [],
				};
			}
			if (id === "../../shared/dshCredentialRef") {
				return { credentialRefFor: () => "STUB_API_KEY" };
			}
			if (id === "../dsh/pideckDshHome") {
				return { pideckUsageProbesDir: (value) => value };
			}
			// ConfigManager 依赖 ../../shared/dshProviderNames 的 normalizeDshDeepseekProvider；.ts 经 node 类型剥离可 require。
			if (id === "../../shared/dshProviderNames") {
				return require("../src/shared/dshProviderNames.ts");
			}
			// ConfigManager 依赖 ./dshUsageEndpoint；其依赖（dshCredentialRef/dshProviderNames/providerMigration）均已被上面 stub。
			if (id === "./dshUsageEndpoint") {
				const src = readFileSync("src/main/config/dshUsageEndpoint.ts", "utf8");
				const out = ts.transpileModule(src, {
					compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
				}).outputText;
				const m = { exports: {} };
				vm.runInNewContext(
					out,
					{
						...sandbox,
						module: m,
						exports: m.exports,
						require: sandbox.require,
					},
					{ filename: "dshUsageEndpoint.ts" },
				);
				return m.exports;
			}
			// providerUsageCustom（余额面板解析）在 trust 测试里不被调用，空实现即可。
			// 它的 providerUsagePath/providerUsageBooster 是无扩展名相对导入，落到下面的兜底 require
			// 会被 Node 的 ESM 解析判 ERR_MODULE_NOT_FOUND，必须在映射表里截断。
			if (id === "./providerUsageCustom") {
				return { parseSub2ApiPanelBalance: () => undefined };
			}
			// 面板登录态续期（sub2apiPanelSession）：ConfigManager 只用它拼余额请求，trust 测试不触达。
			// 真实模块值导入 providerUsageCustom，走兜底 require 会重复踩上面的 ESM 扩展名问题。
			if (id === "./sub2apiPanelSession") {
				return { fetchSub2ApiPanelBalanceWithRefresh: async () => ({ ok: false, reason: "failed", tokens: { accessToken: "" } }) };
			}
			// 用量查询/探测域（providerUsageQueries）：ConfigManager 只把用量与探测入口转发给它，
			// trust 测试不调用这些方法（故不会被实例化）；真实模块内部是无扩展名相对导入，
			// 走下面的兜底 require 会被 Node 的 ESM 解析判 MODULE_NOT_FOUND。
			if (id === "./providerUsageQueries") {
				return { ProviderUsageQueries: class {} };
			}
			// 兜底：相对 specifier 指向未显式 stub 的 .ts 源文件时，按 ConfigManager 所在目录
			// （src/main/config）解析成绝对路径再 require（node 24 类型剥离只认带扩展名的路径；
			// ConfigManager 每加一个 import 都会走到这里）。
			try {
				return require(id);
			} catch (error) {
				if (id.startsWith(".") && error && typeof error === "object" && error.code === "MODULE_NOT_FOUND") {
					return require(path.resolve("src/main/config", `${id}.ts`));
				}
				throw error;
			}
		},
	};
	vm.runInNewContext(outputText, sandbox, { filename: "ConfigManager.ts" });
	return { ...sandbox.exports, getContent: () => content, writes };
}

test("preserves POSIX WSL trust keys under Windows path semantics", async () => {
	const { ConfigManager, getContent, writes } = loadConfigManager();
	const manager = new ConfigManager("C:\\PiDeck\\config");

	await manager.ensureTrustedDirectory("/root/ba_cli/");
	assert.deepEqual(JSON.parse(getContent()), { "/root/ba_cli": true });
	assert.equal(await manager.getProjectTrustDecision("/root/ba_cli/subdir"), true);

	await manager.setProjectTrustDecision("/root/ba_cli/subdir/../private", false);
	assert.deepEqual(JSON.parse(getContent()), {
		"/root/ba_cli": true,
		"/root/ba_cli/private": false,
	});
	assert.equal(await manager.getProjectTrustDecision("/root/ba_cli/private/nested"), false);
	assert.equal(
		writes.every((write) => write.filePath === "C:\\PiDeck\\config\\trust.json"),
		true,
	);
});

test("retains case-insensitive matching for native Windows trust keys", async () => {
	const { ConfigManager } = loadConfigManager();
	const manager = new ConfigManager("C:\\PiDeck\\config");

	await manager.setProjectTrustDecision("C:\\Repo", true);
	assert.equal(await manager.getProjectTrustDecision("c:\\repo\\child"), true);
});
