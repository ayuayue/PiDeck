import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * ACP 工具级归一权限档的「设置侧」契约（docs/acp-permission-levels-plan.md W3）。
 *
 * 这里只测纯函数：档位白名单、旧 bypassPermissions 的读兼容、落盘字段，
 * 以及设置 UI 用来标注「这档怎么下发」的 acpPermissionDelivery。
 * 真实下发（set_config_option / 客户端放行）不在本文件范围。
 */
const levels = loadTsCommonJs("src/shared/acpPermissionLevels.ts");
const { ACP_PERMISSION_LEVELS, isAcpPermissionLevel, resolveAcpToolPermissionLevel, acpToolPermissionFields, acpPermissionDelivery } = levels;

/** VM 沙箱 realm 的数组/对象与主 realm 原型不同，deepStrictEqual 会失配：序列化后比对。 */
function assertDelivery(actual, expected) {
	assert.equal(JSON.stringify(actual), JSON.stringify(expected));
}

test("归一档位白名单：只认五个字面量（大小写/别名都不算档位）", () => {
	assert.equal(JSON.stringify(ACP_PERMISSION_LEVELS), JSON.stringify(["read-only", "ask", "accept-edits", "auto", "bypass"]));
	for (const level of ACP_PERMISSION_LEVELS) assert.equal(isAcpPermissionLevel(level), true, level);
	// 这些是各家的原始值/UI 占位，不是归一档位：设置里必须丢弃而不是按「名字像」硬塞
	for (const value of ["yolo", "acceptEdits", "Accept-Edits", "follow-agent", "", " ", true, false, undefined, null, 42, {}]) {
		assert.equal(isAcpPermissionLevel(value), false, String(value));
	}
});

test("工具档位读取：新字段优先，旧 bypassPermissions:true 归一成全放行", () => {
	assert.equal(resolveAcpToolPermissionLevel({ permissionLevel: "accept-edits" }), "accept-edits");
	assert.equal(resolveAcpToolPermissionLevel({ bypassPermissions: true }), "bypass", "升级前的勾选必须继续生效");
	assert.equal(resolveAcpToolPermissionLevel({ permissionLevel: "ask", bypassPermissions: true }), "ask", "新字段优先于残留的旧布尔");
	assert.equal(resolveAcpToolPermissionLevel({ permissionLevel: "yolo", bypassPermissions: true }), "bypass", "非法新值回落旧布尔");
	assert.equal(resolveAcpToolPermissionLevel({ permissionLevel: "yolo" }), undefined);
	assert.equal(resolveAcpToolPermissionLevel({ bypassPermissions: false }), undefined);
	assert.equal(resolveAcpToolPermissionLevel({ bypassPermissions: "yes" }), undefined);
	assert.equal(resolveAcpToolPermissionLevel({}), undefined, "缺省 = 跟随 agent");
});

test("落盘字段：全放行档同时写旧布尔，其余档只写新字段", () => {
	assert.equal(JSON.stringify(acpToolPermissionFields(undefined)), "{}");
	assert.equal(JSON.stringify(acpToolPermissionFields("bypass")), JSON.stringify({ permissionLevel: "bypass", bypassPermissions: true }));
	assert.equal(JSON.stringify(acpToolPermissionFields("auto")), JSON.stringify({ permissionLevel: "auto" }));
	assert.equal(JSON.stringify(acpToolPermissionFields("read-only")), JSON.stringify({ permissionLevel: "read-only" }));
});

test("下发方式标注：声明表优先，未声明按降级矩阵（不硬编码 flag/取值）", () => {
	// 声明表覆盖的：直接给 option 取值或启动参数
	assertDelivery(acpPermissionDelivery("agy", "read-only"), { kind: "option", value: "plan" });
	assertDelivery(acpPermissionDelivery("agy", "accept-edits"), { kind: "option", value: "accept-edits" });
	assertDelivery(acpPermissionDelivery("agy", "bypass"), { kind: "flag", args: ["acp", "--dangerously-skip-permissions"] });
	assertDelivery(acpPermissionDelivery("codex-acp", "auto"), { kind: "option", value: "agent" });
	assertDelivery(acpPermissionDelivery("qoder", "bypass"), { kind: "flag", args: ["--permission-mode", "bypass_permissions"] });
	assertDelivery(acpPermissionDelivery("gemini-cli", "bypass"), { kind: "option", value: "yolo" });

	// 声明表没有的档：auto/bypass 由客户端就地放行，其余不伪造（fail-closed）
	assertDelivery(acpPermissionDelivery("codex-acp", "accept-edits"), { kind: "unsupported" });
	assertDelivery(acpPermissionDelivery("kimi", "accept-edits"), { kind: "unsupported" });
	// 未识别的自建工具：只有「全放行」能由客户端代答，其余不伪造
	// （auto 的语义是 agent 自己判定，客户端全放行比用户选的更松 —— 宁可报不支持）
	assertDelivery(acpPermissionDelivery("unknown", "auto"), { kind: "unsupported" });
	assertDelivery(acpPermissionDelivery("unknown", "bypass"), { kind: "client-auto-approve" });
	assertDelivery(acpPermissionDelivery("unknown", "read-only"), { kind: "unsupported" });
	assertDelivery(acpPermissionDelivery("unknown", "ask"), { kind: "unsupported" });
});

test("全放行档的 flag 文案必须说明「不改参数也会放行」，三份词典齐", () => {
	const key = "acp.permissionLevelDeliveryFlagFallback";
	const zhCN = loadTsCommonJs("src/renderer/src/i18n/rendererCopy.zh-CN.ts").zhCN;
	const enUS = loadTsCommonJs("src/renderer/src/i18n/rendererCopy.en-US.ts").enUS;
	for (const [locale, copy] of [
		["zh-CN", zhCN],
		["en-US", enUS],
	]) {
		assert.ok(Object.hasOwn(copy, key), `${locale} 缺 ${key}`);
		assert.match(copy[key], /\{args\}/, `${locale} 的 ${key} 要带 {args} 占位符`);
	}
});
