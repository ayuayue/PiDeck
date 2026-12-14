/**
 * ACP 输入框后端切换契约：
 * 1. 原生 CLI 和 ACP 适配器按协议分组，直接选择所需工具；
 * 2. 主进程甩文件引用：切到 acp 与 imagegen 同款 filePath/piSessionId 清空——
 *    ACP 会话由 agent CLI 自持（session/new 在远端），残留 pi 文件引用会让历史
 *    加载 ENOENT；
 * 3. 渲染层 changeBackend 切 acp 必须带工具预选（激活链 spawn 按工具表取命令行），
 *    工具表为空时不切换（提示引导）；
 * 4. UpdateSessionRecordInput 暴露 acpToolId（草稿期预选通道）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Fragment } from "react";
import { sessionIpcSource } from "./helpers/sessionIpcSources.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const read = (path) => readFileSync(path, "utf8");

function elements(node) {
	if (Array.isArray(node)) return node.flatMap(elements);
	return node?.props ? [node, ...elements(node.props.children)] : [];
}

test("原生 CLI 与 ACP 按协议分组，保留组内顺序，禁用工具和空组不显示", () => {
	const { groupAcpTools } = loadTsCommonJs("src/shared/acpToolPresets.ts");
	const adapter = { id: "adapter", name: "Codex CLI" };
	const native = { id: "native", name: "Local", protocol: "codex-app-server" };
	const custom = { id: "custom", protocol: "acp", enabled: true };
	const disabled = { ...native, id: "disabled", enabled: false };
	const groups = groupAcpTools([adapter, native, disabled, custom]);
	assert.deepEqual(Array.from(groups.find((group) => group.labelKey === "sessionBackend.acp").tools), [adapter, custom]);
	assert.deepEqual(Array.from(groups.find((group) => group.labelKey === "sessionBackend.cli").tools), [native]);
	assert.equal(groupAcpTools([disabled, adapter]).length, 1);
	assert.equal(groupAcpTools([disabled]).length, 0);
});

test("Web 选择器展示协议对应的说明，点击原生 CLI 仍传递外部工具 id", () => {
	const { WebBackendSelector } = loadTsCommonJs("src/renderer/src/web/WebBackendSelector.tsx", {
		stubs: {
			react: { Fragment, useState: () => [true, () => {}] },
			"lucide-react": { Check: "check", ChevronsUpDown: "chevrons" },
			"@/components/session/SessionSourceBadge": { AcpToolLogo: "logo" },
			"@/components/ui-shadcn/button": { Button: "trigger" },
			"@/i18n": { t: (key) => key },
			"@/lib/utils": { cn: () => "" },
			"./WebBottomSheet": { WebBottomSheet: "sheet" },
		},
	});
	const acpTools = [
		{ id: "native", name: "Native", protocol: "codex-app-server" },
		{ id: "adapter", name: "Codex CLI" },
	];
	const calls = [];
	const tree = WebBackendSelector({ backend: "acp", acpToolId: "adapter", acpTools, locked: false, onChange: (...args) => calls.push(args) });
	const nodes = elements(tree);
	for (const [id, label, description] of [
		["native", "sessionBackend.cli", "web.backendCliToolDesc"],
		["adapter", "sessionBackend.acp", "web.backendAcpToolDesc"],
	]) {
		assert.ok(nodes.some((node) => node.type === "p" && node.props.children === label));
		const item = nodes.find((node) => node.type === "button" && node.key === id);
		assert.ok(elements(item).some((node) => node.props.children === description));
		assert.equal(item.props["aria-pressed"], id === "adapter");
		item.props.onClick();
	}
	assert.deepEqual(calls, [["acp", "native"]]);
});

test("picker 选中即切后端和工具，回显当前工具", () => {
	const atoms = {
		acpEnabledAtom: false,
		acpToolsAtom: [
			{ id: "native", name: "Native", protocol: "codex-app-server" },
			{ id: "adapter", name: "Codex CLI" },
		],
	};
	const { ComposerBackendPicker } = loadTsCommonJs("src/renderer/src/components/session/ComposerComponents.tsx", {
		stubs: {
			jotai: { useAtomValue: (value) => value },
			"../../atoms": atoms,
			"../../i18n": { t: (key) => key },
			"../ui-shadcn/select": { Select: "select", SelectTrigger: "trigger", SelectContent: "content", SelectGroup: "group", SelectLabel: "label", SelectItem: "item" },
			"./SessionSourceBadge": { AcpToolLogo: "logo", PiLogo: "pi", DshLogo: "dsh" },
			"../../hooks/useComposerModeAvailability": {},
			"../../hooks/useProviderUsage": {},
			"../../hooks/useBackendModelCatalog": {},
			"../../utils/notice": {},
			"./PromptEnhanceControls": {},
			"./ModelThinkingChip": {},
			"../app/AppParts": {},
			"./ComposerImageGenOptions": {},
			"./ComposerVideoGenOptions": {},
			"../app/ProviderUsageInline": {},
			"../ui-shadcn/command-picker": {},
			"./sessionPickerOptions": {},
			"./composer/ComposerModeChip": {},
			"./AcpConfigControls": {},
			"./ModelPriceTagBadge": {},
		},
	});
	const calls = [];
	const render = (backend) => ComposerBackendPicker({ backend, acpToolId: "adapter", onChangeBackend: (...args) => calls.push(args) });
	const groups = (tree) => elements(tree).filter((node) => node.type === "group");
	assert.equal(groups(render("pi")).length, 0);
	const current = render("acp");
	assert.equal(current.props.value, "acp:adapter");
	assert.equal(groups(current).length, 2);
	atoms.acpEnabledAtom = true;
	const picker = render("pi");
	const items = groups(picker).map((group) => [elements(group).find((node) => node.type === "label").props.children, elements(group).find((node) => node.type === "item").props.value]);
	assert.deepEqual(Object.fromEntries(items), { "sessionBackend.cli": "acp:native", "sessionBackend.acp": "acp:adapter" });
	picker.props.onValueChange("acp:native");
	assert.deepEqual(calls, [["acp", "native"]]);
});

test("acp 后端隐藏 pi 模型/思考 chip(两套模型语义不混用)", () => {
	const source = read("src/renderer/src/components/session/ComposerComponents.tsx");
	assert.match(source, /isMediaComposer \|\| props\.backend === "acp" \? null : \(\s*<ModelThinkingChip/, "acp 后端必须隐藏 ModelThinkingChip");
	assert.match(source, /focus-visible:ring-0/, "picker 不得有 focus 环闪");
});

test("controller：切 acp 必须带工具预选，空表不切换", () => {
	const source = read("src/renderer/src/hooks/useSessionComposerController.ts");
	const change = source.slice(source.indexOf("const changeBackend = useCallback"), source.indexOf("const changeAcpTool"));
	assert.match(change, /next === "acp"/, "changeBackend 必须有 acp 分支");
	assert.match(change, /record\?\.acpToolId \?\? tools\[0\]\?\.id/, "默认工具 = 会话已选 ?? 登记表第一项");
	assert.match(change, /if \(!acpToolId\) \{[\s\S]*?return;/, "空工具表必须拒绝切换");
	assert.match(change, /acpToolId \} : \{\}/, "updateRecord 必须带 acpToolId");
	// 二级选择回调：草稿期写 record.acpToolId
	const changeTool = source.slice(source.indexOf("const changeAcpTool"), source.indexOf("\n};", source.indexOf("const changeAcpTool")));
	assert.match(changeTool, /updateRecord\(sessionId, \{ acpToolId: toolId \}\)/, "changeAcpTool 写工具预选");
});

test("主进程：切到 acp 与 imagegen 同款甩开 pi 会话文件引用", () => {
	const source = sessionIpcSource;
	assert.match(source, /patch\.backend === "imagegen" \|\| patch\.backend === "videogen" \|\| patch\.backend === "acp" \? \{ filePath: null, piSessionId: null \}/, "acp 切换必须清 filePath/piSessionId");
});

test("契约类型：UpdateSessionRecordInput 暴露 acpToolId 草稿期预选", () => {
	const source = read("src/shared/types/session.ts");
	assert.match(source, /acpToolId\?: string \| null;/, "UpdateSessionRecordInput 必须含 acpToolId");
});

test("纯函数：切 acp 模型清空（backendSwitchDefaults 非 pi 分支）", async () => {
	// 直接引用同目录既有测试已覆盖的行为，这里锁源码注释对 acp 的说明存在，
	// 防止后人把 acp 误加进「保留模型」分支。
	const source = read("src/renderer/src/utils/backendSwitchDefaults.ts");
	assert.match(source, /next !== "pi"/, "非 pi 后端一律清空模型（acp 含于其中）");
});
