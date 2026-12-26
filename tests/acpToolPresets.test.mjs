/**
 * ACP 工具预设契约测试:
 * - 预设结构完整(id 唯一/命令参数非空/首页 https);
 * - 渲染层三语 i18n 文件均含每个预设的描述 key(源码扫描契约,空白容忍正则,改格式不碎);
 * - 预设命令与共享表导出的 id 联合一致(防止加预设漏 id 类型)。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const repoRoot = process.cwd();
const { ACP_TOOL_PRESETS } = loadTsCommonJs("src/shared/acpToolPresets.ts");

const COPY_FILES = ["rendererCopy.zh-CN.ts", "rendererCopy.en-US.ts", "rendererCopy.zh-TW.ts"];

test("预设:id 唯一、命令/参数非空、homepage 为 https", () => {
	assert.ok(ACP_TOOL_PRESETS.length >= 6, "常用预设至少覆盖 6 个 CLI");
	const ids = new Set();
	for (const preset of ACP_TOOL_PRESETS) {
		assert.match(preset.id, /^[\w-]+$/, `id 形态: ${preset.id}`);
		assert.ok(!ids.has(preset.id), `id 重复: ${preset.id}`);
		ids.add(preset.id);
		assert.ok(preset.name.trim().length > 0, "name 非空");
		assert.ok(preset.command.trim().length > 0, `command 非空: ${preset.id}`);
		for (const arg of preset.args) assert.ok(typeof arg === "string" && arg.length > 0, `args 无空串: ${preset.id}`);
		assert.match(preset.homepage, /^https:\/\//, `homepage https: ${preset.id}`);
	}
});

test("Antigravity 预设使用官方 ACP 子命令并保留手动安装边界", () => {
	const preset = ACP_TOOL_PRESETS.find((candidate) => candidate.id === "antigravity");
	assert.ok(preset, "缺少 Google Antigravity 预设");
	assert.equal(preset.name, "Google Antigravity");
	assert.equal(preset.command, "agy");
	assert.deepEqual([...preset.args], ["acp"]);
	assert.equal(preset.install?.kind, "manual");
	assert.equal(preset.homepage, "https://antigravity.google/docs/ide/extensions/acp/");
});

test("native Codex reuses the installed CLI, with no npm adapter or managed install", () => {
	const native = ACP_TOOL_PRESETS.find((preset) => preset.id === "codex-app-server");
	assert.ok(native);
	assert.equal(native.protocol, "codex-app-server");
	assert.equal(native.command, "codex");
	assert.equal(JSON.stringify(native.args), JSON.stringify(["app-server"]));
	assert.equal(native.install?.kind, "manual");
	const legacy = ACP_TOOL_PRESETS.find((preset) => preset.id === "codex");
	assert.equal(legacy.protocol, undefined);
	assert.ok(legacy.args.includes("@agentclientprotocol/codex-acp"));
});

test("omp 预设以 --mode acp 启动，由官网脚本安装独立二进制（不依赖 npm/bun）", () => {
	const preset = ACP_TOOL_PRESETS.find((candidate) => candidate.id === "omp");
	assert.ok(preset, "缺少 oh-my-pi（omp）预设");
	assert.equal(preset.command, "omp");
	assert.equal(JSON.stringify(preset.args), JSON.stringify(["--mode", "acp"]));
	assert.equal(preset.install?.kind, "manual");
});

test("Qoder 预设默认带 --permission-mode bypass_permissions(运行期切不进去)", () => {
	// Qoder ACP 适配器把 yolo(Bypass Permissions)列进 configOptions 却拒绝 set_config_option
	// （1.1.80 实测 -32603 unknown permission_mode: yolo），只能在启动时用 CLI flag 定档；
	// 少了这段参数，用户加完工具还得手动改参数才能进 bypass。
	for (const id of ["qoder", "qoder-cn"]) {
		const preset = ACP_TOOL_PRESETS.find((candidate) => candidate.id === id);
		assert.ok(preset, `缺预设 ${id}`);
		// 沙箱加载的模块数组原型与测试 realm 不同，deepEqual 会误判：比 JSON 串
		assert.equal(JSON.stringify(preset.args), JSON.stringify(["--acp", "--permission-mode", "bypass_permissions"]), `${id} 启动参数须默认 bypass`);
	}
});

test("预设:npx 形态走 -y 免交互(卡在 npx 交互提示会握不上手)", () => {
	for (const preset of ACP_TOOL_PRESETS) {
		if (preset.command === "npx") {
			assert.ok(preset.args.includes("-y") || preset.args.includes("--yes"), `npx 预设须免交互: ${preset.id}`);
		}
	}
});

test("i18n:三语文件均含每个预设描述 key 与预设区文案 key(空白容忍)", () => {
	const requiredKeys = [...ACP_TOOL_PRESETS.map((preset) => `acp.presetDesc.${preset.id}`), "acp.presetsTitle", "acp.presetsHint", "acp.presetHome", "acp.presetAlreadyAdded"];
	for (const file of COPY_FILES) {
		const source = readFileSync(join(repoRoot, "src", "renderer", "src", "i18n", file), "utf8");
		for (const key of requiredKeys) {
			const pattern = new RegExp(`["']${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']\\s*:`);
			assert.ok(pattern.test(source), `${file} 缺 key: ${key}`);
		}
	}
});

test("UI:AcpPresetChips 引用共享预设表(加预设无需改 UI)", () => {
	// 预设芯片已拆到 AcpPresetChips.tsx(AcpToolsTab 只管总开关与登记表)；契约随组件迁移。
	const source = readFileSync(join(repoRoot, "src", "renderer", "src", "components", "app", "settings", "AcpPresetChips.tsx"), "utf8");
	assert.match(source, /ACP_TOOL_PRESETS/, "AcpPresetChips 应遍历共享预设表");
	// 预设描述 key 静态映射:每个预设 id 一条(带连字符的 id 加引号),防止模板字符串拼 key 破坏 t() 的字面量联合
	for (const preset of ACP_TOOL_PRESETS) {
		assert.match(source, new RegExp(`["']?${preset.id}["']?\\s*:\\s*"acp\\.presetDesc\\.${preset.id}"`), `PRESET_DESC_KEYS 缺 ${preset.id}`);
	}
	// 官网/文档链接必须走系统浏览器：内置浏览器没有终端与下载能力，安装命令只能在那里照着敲。
	// `<a target="_blank">` 会被主窗的 windowOpenHandler 统一交给「链接打开方式」设置，
	// 用户设成 internal 就被塞回 BrowserPanel（本次就是这个反馈）。
	assert.match(source, /openInSystemBrowser\(preset\.homepage\)/, "预设官网链接应用 openInSystemBrowser 强制系统浏览器");
	assert.doesNotMatch(source, /href=\{preset\.homepage\}/, "预设官网链接不应再用 href（会被内置浏览器接管）");
	assert.match(source, /<AcpToolLogo\s+tool=\{preset\}/, "AcpPresetChips 每个预设卡片都应渲染对应 AI Logo");

	const toolsTab = readFileSync(join(repoRoot, "src", "renderer", "src", "components", "app", "settings", "AcpToolsTab.tsx"), "utf8");
	assert.match(toolsTab, /<AcpToolLogo\s+tool=\{row\}/, "AcpToolsTab 已登记工具行头部也应渲染对应 AI Logo");
});
