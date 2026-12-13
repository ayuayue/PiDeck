import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * ACP 权限档位归一（docs/acp-permission-levels-plan.md W1）。
 *
 * 用例里的枚举值全部来自真实握手/源码（见计划文档 §2），不是编出来的值名：
 * agy 1.5.23、codex-acp 2.13.0、CodeBuddy 2.178.1、Qoder 1.1.80、
 * claude-agent-acp、Gemini CLI（acpUtils.ts:buildAvailableModes）、Kimi（acp-server/src/modes.ts）。
 */
const levels = loadTsCommonJs("src/shared/acpPermissionLevels.ts");
const toolConfig = loadTsCommonJs("src/main/acp/acpToolConfig.ts");
const { identifyAcpModeLevel, findAcpModeValueForLevel, hasNativeAcpPermissionLevel, acpPermissionRoute, resolveAcpPermissionAgent, isAcpAutoApproveLevel, normalizeAcpModeValue } = levels;

const select = (values, currentValue) => ({ id: "mode", category: "mode", type: "select", currentValue: currentValue ?? values[0], options: values.map((value) => ({ value })) });

/** 各 agent 真实枚举值 → 期望档位。 */
const LEVEL_CASES = [
	["agy", { default: "ask", "accept-edits": "accept-edits", plan: "read-only" }],
	["codex-acp", { "read-only": "read-only", "workspace-write": "ask", agent: "auto", "agent-full-access": "bypass" }],
	["codebuddy", { default: "ask", bypassPermissions: "bypass", acceptEdits: "accept-edits", auto: "auto", plan: "read-only" }],
	["qoder", { default: "ask", accept_edits: "accept-edits", auto: "auto", bypass_permissions: "bypass", yolo: "bypass" }],
	["claude-agent-acp", { default: "ask", acceptEdits: "accept-edits", plan: "read-only", auto: "auto", bypassPermissions: "bypass" }],
	["gemini-cli", { default: "ask", auto_edit: "accept-edits", yolo: "bypass", plan: "read-only" }],
	["kimi", { default: "ask", plan: "read-only", auto: "auto", yolo: "bypass" }],
];

test("按 agent 声明表识别真实枚举值", () => {
	for (const [agent, cases] of LEVEL_CASES) {
		for (const [value, expected] of Object.entries(cases)) {
			assert.equal(identifyAcpModeLevel(agent, value), expected, `${agent} 的 ${value} 应为 ${expected}`);
		}
	}
});

test("native Codex identity is explicit and only advertises supported permission levels", () => {
	const native = resolveAcpPermissionAgent({ command: "C:/tools/codex.cmd", args: ["app-server"], protocol: "codex-app-server" });
	assert.equal(native, "codex-app-server");
	for (const level of ["read-only", "ask", "bypass"]) {
		assert.equal(acpPermissionRoute(native, level)?.value, level);
		assert.equal(identifyAcpModeLevel(native, level), level);
	}
	assert.equal(acpPermissionRoute(native, "auto"), undefined);
	assert.equal(acpPermissionRoute(native, "accept-edits"), undefined);
	assert.equal(resolveAcpPermissionAgent({ command: "codex", args: ["app-server"] }), "unknown", "command names must not silently opt into a native protocol");
	assert.equal(resolveAcpPermissionAgent({ command: "npx", args: ["-y", "@agentclientprotocol/codex-acp"] }), "codex-acp");
});

test("同一个值名在不同 agent 上语义不同：codex 的 agent=Auto review，cursor 的 agent=全工具（未声明就不认）", () => {
	assert.equal(identifyAcpModeLevel("codex-acp", "agent"), "auto");
	// Cursor 的 agent 是「工具集全开」而非审批档，未进声明表 → 落回通用值表（agent→auto），
	// 但它不是 bypass，绝不能把它的「全工具」当全放行。
	assert.notEqual(identifyAcpModeLevel("unknown", "agent"), "bypass");
});

test("未声明 agent 走关键词兜底：读 name/description 而不是猜值名", () => {
	assert.equal(identifyAcpModeLevel("unknown", "mode-x", "Bypass permissions", undefined), "bypass");
	assert.equal(identifyAcpModeLevel("unknown", "mode-y", "Read-only", "no tool execution"), "read-only");
	assert.equal(identifyAcpModeLevel("unknown", "mode-z", "Accept edits", "Approve file edits without asking"), "accept-edits");
	assert.equal(identifyAcpModeLevel("unknown", "mode-w", "Auto review", "Only ask for unsafe actions"), "auto");
	assert.equal(identifyAcpModeLevel("unknown", "mode-v", "Default", "Ask before edits and commands"), "ask");
	// 一律认不出：返回 undefined，调用方按「未声明」处理（不硬塞档位）
	assert.equal(identifyAcpModeLevel("unknown", "mode-q"), undefined);
});

test("在枚举里找某一档：有就给出该 agent 自己的取值，没有就 undefined", () => {
	const agy = select(["default", "accept-edits", "plan"]);
	assert.equal(findAcpModeValueForLevel(agy, "accept-edits", "agy"), "accept-edits");
	assert.equal(findAcpModeValueForLevel(agy, "bypass", "agy"), undefined, "agy 没有全放行档（这正是用户被逐条审批的根因）");

	const codex = select(["read-only", "workspace-write", "agent", "agent-full-access"]);
	assert.equal(findAcpModeValueForLevel(codex, "bypass", "codex-acp"), "agent-full-access", "旧字面量表认不出这个值（G1）");
	assert.equal(findAcpModeValueForLevel(codex, "auto", "codex-acp"), "agent");

	const qoder = select(["default", "accept_edits", "auto", "bypass_permissions"]);
	assert.equal(findAcpModeValueForLevel(qoder, "bypass", "qoder"), "bypass_permissions");
	assert.equal(findAcpModeValueForLevel(qoder, "accept-edits", "qoder"), "accept_edits");

	const gemini = select(["default", "auto_edit", "yolo", "plan"]);
	assert.equal(findAcpModeValueForLevel(gemini, "bypass", "gemini-cli"), "yolo");
	assert.equal(findAcpModeValueForLevel(gemini, "accept-edits", "gemini-cli"), "auto_edit");
});

test("hasNativeAcpPermissionLevel：枚举里真有才算，unsupported 声明一律 false", () => {
	assert.equal(hasNativeAcpPermissionLevel(select(["default", "accept-edits", "plan"]), "bypass", "agy"), false);
	assert.equal(hasNativeAcpPermissionLevel(select(["read-only", "agent-full-access"]), "bypass", "codex-acp"), true);
	assert.equal(hasNativeAcpPermissionLevel(undefined, "bypass", "codex-acp"), false);
	assert.equal(hasNativeAcpPermissionLevel(select(["default", "yolo"]), "ask", "gemini-cli"), true);
});

test("声明表区分下发手段：option / 启动参数 / 显式不支持", () => {
	const option = acpPermissionRoute("agy", "accept-edits");
	assert.equal(option.kind, "option");
	assert.equal(option.value, "accept-edits");
	const agyBypass = acpPermissionRoute("agy", "bypass");
	assert.equal(agyBypass.kind, "flag");
	assert.deepEqual([...agyBypass.args], ["acp", "--dangerously-skip-permissions"]);
	const qoderBypass = acpPermissionRoute("qoder", "bypass");
	assert.equal(qoderBypass.kind, "flag");
	assert.deepEqual([...qoderBypass.args], ["--permission-mode", "bypass_permissions"]);
	const codebuddyBypass = acpPermissionRoute("codebuddy", "bypass");
	assert.equal(codebuddyBypass.kind, "option");
	assert.equal(codebuddyBypass.value, "bypassPermissions");
	assert.equal(acpPermissionRoute("unknown", "bypass"), undefined);
});

test("客户端自动放行只对 auto / bypass 档成立", () => {
	assert.equal(isAcpAutoApproveLevel("bypass"), true, "客户端只能代实现「不要再问我」");
	assert.equal(isAcpAutoApproveLevel("auto"), false, "auto 是 agent 自判定，客户端全放行会超过用户所选");
	assert.equal(isAcpAutoApproveLevel("accept-edits"), false, "accept-edits 只放行编辑，命令必须照旧问");
	assert.equal(isAcpAutoApproveLevel("ask"), false);
});

test("工具身份识别：按 command/args 认，不认识就 unknown（不按名字猜）", () => {
	assert.equal(resolveAcpPermissionAgent({ command: "agy", args: ["acp"] }), "agy");
	assert.equal(resolveAcpPermissionAgent({ command: "C:\\tools\\agy.exe", args: ["acp"] }), "agy");
	assert.equal(resolveAcpPermissionAgent({ command: "npx", args: ["-y", "@agentclientprotocol/codex-acp"] }), "codex-acp");
	assert.equal(resolveAcpPermissionAgent({ command: "npx", args: ["-y", "@agentclientprotocol/claude-agent-acp"] }), "claude-agent-acp");
	assert.equal(resolveAcpPermissionAgent({ command: "npx", args: ["-y", "@tencent-ai/codebuddy-code", "--acp"] }), "codebuddy");
	assert.equal(resolveAcpPermissionAgent({ command: "qodercli", args: ["--acp"] }), "qoder");
	assert.equal(resolveAcpPermissionAgent({ command: "gemini", args: ["--acp"] }), "gemini-cli");
	assert.equal(resolveAcpPermissionAgent({ command: "kimi", args: ["acp"] }), "kimi");
	assert.equal(resolveAcpPermissionAgent({ command: "my-own-agent", args: ["acp"] }), "unknown");
});

test("值名归一：大小写/下划线/连字符不参与比较", () => {
	assert.equal(normalizeAcpModeValue("Bypass_Permissions"), "bypasspermissions");
	assert.equal(normalizeAcpModeValue("accept-edits"), normalizeAcpModeValue("acceptEdits"));
});

test("acpToolConfig 的 bypass 识别接上声明表，且保持既有强度顺序", () => {
	const { findAcpBypassModeValue, isAcpBypassModeValue } = toolConfig;
	// 既有行为：CodeBuddy 的 fullAccess 强于 bypassPermissions，同时出现取前者
	assert.equal(findAcpBypassModeValue(select(["bypassPermissions", "fullAccess"])), "fullAccess");
	assert.equal(findAcpBypassModeValue(select(["auto", "yolo"])), "yolo");
	// 新增：codex 的 agent-full-access 不再落空
	assert.equal(findAcpBypassModeValue(select(["read-only", "agent-full-access"]), "codex-acp"), "agent-full-access");
	assert.equal(findAcpBypassModeValue(select(["read-only", "agent-full-access"])), "agent-full-access");
	// 没有全放行档：仍然 undefined（调用方据此决定客户端自动放行）
	assert.equal(findAcpBypassModeValue(select(["default", "accept-edits", "plan"]), "agy"), undefined);
	assert.equal(isAcpBypassModeValue("agent-full-access"), true);
	assert.equal(isAcpBypassModeValue("yolo"), true);
	assert.equal(isAcpBypassModeValue("accept-edits"), false);
	assert.equal(isAcpBypassModeValue(false), false);
});

test("提示文案在渲染层字典中可用（toast 用 t() 解析）", () => {
	const key = toolConfig.acpPermissionAutoApprovedNotice("Google Antigravity").i18nKey;
	const zhCN = loadTsCommonJs("src/renderer/src/i18n/rendererCopy.zh-CN.ts").zhCN;
	const enUS = loadTsCommonJs("src/renderer/src/i18n/rendererCopy.en-US.ts").enUS;
	for (const [locale, copy] of [
		["zh-CN", zhCN],
		["en-US", enUS],
	]) {
		assert.ok(Object.hasOwn(copy, key), `${locale} 缺 ${key}`);
	}
	assert.match(zhCN[key], /\{tool\}/, "占位符要和 agents:notice 的 i18nParams 对齐");
});
