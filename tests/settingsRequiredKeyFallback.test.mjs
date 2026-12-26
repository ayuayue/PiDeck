import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * AppSettings 必填键兜底守卫（稳定性约束 4「向后兼容」的可判定化）：
 * 加载路径是 { ...defaultSettings, ...parsed } —— 旧 settings.json 缺任何键时，
 * 必填键必须有 defaultSettings 兜底，或在 load 的归一化块里显式赋值；
 * 否则升级后该键 = undefined，UI/主进程静默漂移（AGENTS 明令禁止的一类回归）。
 * 可选键（?:）按设计允许缺省，消费侧自行 ?? 兜底。
 */
const STORE = readFileSync("src/main/settings/SettingsStore.ts", "utf8");
// 外网访问族的归一化搬到了独立模块（SettingsStore 只留一行调用），守卫要跟着读那份源码。
const REMOTE_SANITIZE = readFileSync("src/main/settings/webRemoteSettingsSanitize.ts", "utf8");

/** 按花括号深度提取字面量/类型体，剥掉注释后再计数，避免嵌套截断（正则法在这里裁过跟头）。 */
function extractBody(source, marker) {
	const start = source.indexOf(marker);
	assert.ok(start >= 0, `marker not found: ${marker}`);
	const open = source.indexOf("{", start);
	let depth = 0;
	for (let i = open; i < source.length; i++) {
		if (source[i] === "{") depth++;
		else if (source[i] === "}") {
			depth--;
			if (depth === 0) return source.slice(open + 1, i);
		}
	}
	throw new Error(`unbalanced braces after marker: ${marker}`);
}

function stripComments(text) {
	return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

function topLevelKeys(body) {
	// biome tab 缩进：顶层键恰好一个 tab；嵌套块（内联对象/函数体）至少两个
	return [...body.matchAll(/^\t([A-Za-z_][A-Za-z0-9_]*)(\?)?:/gm)].map((m) => ({ name: m[1], optional: Boolean(m[2]) }));
}

// 由编译器展开所有交叉类型。拆出下一组设置时不再依赖声明所在的文件和缩进。
function appSettingsTypeKeys() {
	const file = "src/shared/types/settings.ts";
	const program = ts.createProgram([file], { types: [], noLib: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler });
	const checker = program.getTypeChecker();
	const declaration = program.getSourceFile(file).statements.find((node) => ts.isTypeAliasDeclaration(node) && node.name.text === "AppSettings");
	const keys = checker
		.getTypeAtLocation(declaration)
		.getProperties()
		.map((key) => ({ name: key.name, optional: Boolean(key.flags & ts.SymbolFlags.Optional) }));
	for (const name of ["sessionAutoArchiveEnabled", "chatContentWidthPct", "webServiceEnabled"])
		assert.ok(
			keys.some((key) => key.name === name),
			name,
		);
	return keys;
}

const { createDefaultSessionAutoArchiveSettings } = loadTsCommonJs("src/shared/types/sessionAutoArchive.ts");

test("旧版空配置在隔离目录加载后，所有必填设置都具备实际值", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pideck-settings-fallback-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "settings.json"), "{}");
	const { SettingsStore } = loadTsCommonJs("src/main/settings/SettingsStore.ts", {
		stubs: {
			electron: { app: { getPath: () => root }, BrowserWindow: class {}, Menu: { setApplicationMenu: () => undefined } },
			"../logging/sharedLogger": { getAppLogger: () => undefined },
			"../git/gitExecutable": { setConfiguredGitPath: () => undefined },
		},
	});
	const store = new SettingsStore();
	await store.load();
	const actual = store.get();
	const missing = appSettingsTypeKeys().filter(({ name, optional }) => !optional && actual[name] === undefined);
	assert.deepEqual(missing, []);
});

test("AppSettings 每个必填键都有 defaultSettings 兜底或 load 归一化显式赋值", () => {
	const typeKeys = appSettingsTypeKeys();
	const defaultKeys = new Set(topLevelKeys(stripComments(extractBody(STORE, "const defaultSettings: AppSettings = {"))).map((k) => k.name));
	const defaults = extractBody(STORE, "const defaultSettings: AppSettings = {");
	if (stripComments(defaults).includes("...createDefaultSessionAutoArchiveSettings()")) {
		for (const key of Object.keys(createDefaultSessionAutoArchiveSettings())) defaultKeys.add(key);
	}
	// load 路径里的显式归一：this.settings.x = ... 与 this.settings.x ??= ...（惰性生成）；
	// 外网访问族在独立模块里用 target.x = ... 写回同一份 settings。
	const normalized = new Set([...STORE.matchAll(/this\.settings\.([A-Za-z_][A-Za-z0-9_]*)\s*(?:\?\?=|=[^=])/g), ...REMOTE_SANITIZE.matchAll(/target\.([A-Za-z_][A-Za-z0-9_]*)\s*(?:\?\?=|=[^=])/g)].map((m) => m[1]));
	assert.ok(typeKeys.length > 150, `fixture sanity: AppSettings should have many keys, got ${typeKeys.length}`);
	assert.ok(defaultKeys.size > 100, `fixture sanity: defaultSettings should be substantial, got ${defaultKeys.size}`);
	const uncovered = typeKeys.filter((k) => !k.optional && !defaultKeys.has(k.name) && !normalized.has(k.name)).map((k) => k.name);
	assert.deepEqual(uncovered, [], `必填键既无默认值也无 load 归一化——旧 settings.json 升级后将为 undefined：\n${uncovered.join("\n")}`);
});

test("AppSettings 必填键的缺失会在此测试红灯（自检：人为删除一个默认键的模拟）", () => {
	const typeKeys = appSettingsTypeKeys();
	// 抽一个真实必填键验证守卫逻辑本身能抓到缺失（不修改生产文件，只在内存里模拟）
	const probe = typeKeys.find((k) => !k.optional);
	assert.ok(probe, "fixture sanity: AppSettings must have required keys");
	const simulatedDefaults = new Set(["terminalTheme"]);
	const uncovered = typeKeys.filter((k) => !k.optional && !simulatedDefaults.has(k.name) && !new Set().has(k.name)).map((k) => k.name);
	assert.ok(uncovered.includes(probe.name), "guard logic must flag a required key missing from defaults");
});
