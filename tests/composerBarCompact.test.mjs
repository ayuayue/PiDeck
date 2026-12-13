/**
 * 底栏图标规格契约（2027-02 用户反馈：下面那一排 logo 大小、间隙不统一）。
 *
 * 历史：2026-10 曾把 + / 盾牌 / 快捷消息从 28px 收到 24px、组内 gap-0，用来消掉「两条空列」；
 * 代价是底栏出现两种密度——左区 24px 盒子 + 2px 间距，右区（分支/增强/语音/发送）28px + 8px，
 * 飞书触发器还因为 8px 横向内边距宽到 30px，于是同一排里盒子宽高和间隙都对不齐。
 *
 * 现行规格（全底栏唯一一套）：图标控件一律 28×28 盒子（size-7）、字形 15px、控件间距 4px（gap-1）。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, Fragment } from "react";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function loadFooter(loader = loadTsCommonJs) {
	const pass = ({ children }) => createElement(Fragment, null, children);
	const ui = new Proxy({}, { get: (_, name) => (name === "__esModule" ? true : String(name)) });
	const state = [];
	let cursor = 0;
	const module = loader("src/renderer/src/components/session/ComposerComponents.tsx", {
		stubs: {
			react: {
				useState: (initial) => {
					const index = cursor++;
					if (!(index in state)) state[index] = initial;
					return [
						state[index],
						(value) => {
							state[index] = value;
						},
					];
				},
				useEffect: () => undefined,
			},
			"motion/react": { AnimatePresence: pass },
			jotai: { useAtomValue: () => [] },
			"../../atoms": { sessionIsRemoteAtomFamily: () => false, sessionRemoteExtensionsAtomFamily: () => [] },
			"lucide-react": ui,
			"../../i18n": { t: (key) => key },
			"../../lib/utils": { cn: (...args) => args.filter(Boolean).join(" ") },
			"../../utils/notice": { showNotice: () => undefined },
			"../../hooks/useComposerModeAvailability": { useComposerModeAvailability: () => ({ visibleModes: [], refreshAvailability: () => undefined }) },
			"../../hooks/useBackendModelCatalog": { useBackendModelCatalog: () => ({ models: [] }) },
			"../../hooks/useProviderUsage": { useProviderUsageBatchRefresh: () => ({}) },
			"./PromptEnhanceControls": ui,
			"./ModelThinkingChip": ui,
			"../app/AppParts": ui,
			"./ComposerImageGenOptions": ui,
			"./ComposerVideoGenOptions": ui,
			"../app/ProviderUsageInline": ui,
			"./SessionSourceBadge": ui,
			"../ui-shadcn/button": { Button: "button" },
			"../ui-shadcn/collapsible": ui,
			"../ui-shadcn/command": ui,
			"../ui-shadcn/dialog": ui,
			"../ui-shadcn/dropdown-menu": ui,
			"../ui-shadcn/select": ui,
			"../ui-shadcn/command-picker": ui,
			"./sessionPickerOptions": ui,
			"./composer/ComposerModeChip": ui,
			"./AcpConfigControls": ui,
			"./ModelPriceTagBadge": ui,
		},
	});
	return {
		...module,
		reset: () => {
			cursor = 0;
		},
	};
}

function elements(tree) {
	if (tree == null || typeof tree !== "object") return [];
	if (Array.isArray(tree)) return tree.flatMap(elements);
	return [tree, ...elements(tree.props?.children)];
}

test("footer keeps only backend and branch left, metrics right, and model inside the card", () => {
	const { ComposerBottomBar } = loadFooter();
	const stats = createElement("span", { "data-testid": "test-stats" }, "stats");
	const directory = createElement("span", { "data-testid": "test-directory" }, "project");
	const props = {
		renderLayout: ({ toolbar, statusBar }) => createElement(Fragment, null, toolbar, statusBar),
		additionalMenuItems: directory,
		sessionId: "s",
		record: {},
		backend: "pi",
		composerAgentMode: "normal",
		statsLine: stats,
		gitInfo: { current: "dev", branches: ["dev", "main"] },
		onSwitchBranch: () => undefined,
	};
	const tree = ComposerBottomBar({ ...props, cwd: "/real/runtime" });
	const footer = elements(tree).find((node) => node.props?.["data-testid"] === "composer-footer-row");
	const [context, right] = footer.props.children;
	assert.equal(context.props["data-testid"], "composer-footer-context");
	const leftNodes = elements(context);
	const directoryIndex = leftNodes.findIndex((node) => node.props?.["data-testid"] === "test-directory");
	const backendIndex = leftNodes.findIndex((node) => node.type?.name === "ComposerBackendPicker" || (node.type === "button" && node.props.className?.includes(" backend ")));
	const branchIndex = leftNodes.findIndex((node) => node.type?.name === "ComposerBranchSwitcher");
	assert.equal(directoryIndex, -1, "legacy directory slots must not render in the footer");
	assert.ok(elements(tree).includes(directory), "project selection remains available in the add menu");
	assert.ok(backendIndex >= 0 && backendIndex < branchIndex, "left controls follow backend → Git branch");
	assert.equal(
		leftNodes.some((node) => node.props?.["data-testid"] === "composer-cwd"),
		false,
	);
	assert.equal(
		elements(right).some((node) => node.type === "ModelThinkingChip" || node.type?.name === "ModelThinkingChip"),
		false,
		"model and thinking controls stay inside the input card",
	);
	assert.ok(
		elements(tree).some((node) => node.type === "ModelThinkingChip" || node.type?.name === "ModelThinkingChip"),
		"model and thinking controls render in the input-card toolbar",
	);
	assert.ok(elements(right).includes(stats));
	const pathOnly = ComposerBottomBar({ ...props, additionalMenuItems: undefined, cwd: "C:\\work\\project\\nested" });
	const pathLabel = elements(pathOnly).find((node) => node.props?.["data-testid"] === "composer-cwd");
	assert.equal(pathLabel, undefined, "no path label or tooltip is rendered in the footer");
	assert.equal(elements(tree).filter((node) => node.type === "button" && node.props.className?.includes(" backend ")).length, 1);
	const lockedHistory = ComposerBottomBar({ ...props, onChangeBackend: undefined });
	const historyLeft = elements(lockedHistory).find((node) => node.props?.["data-testid"] === "composer-footer-context");
	assert.ok(
		elements(historyLeft).some((node) => node.type === "button" && node.props.className?.includes(" backend ")),
		"history shows backend read-only",
	);
	assert.ok(
		elements(historyLeft).some((node) => node.type?.name === "ComposerBranchSwitcher"),
		"history retains the Git switcher",
	);
	const selectable = ComposerBottomBar({ ...props, onChangeBackend: () => undefined });
	assert.equal(elements(selectable).filter((node) => node.type?.name === "ComposerBackendPicker").length, 1);
	assert.equal(elements(selectable).filter((node) => node.type === "button" && node.props.className?.includes(" backend ")).length, 0);
});

test("draft, sent and history footer states lock directory/backend as needed but keep Git branch selectable", () => {
	const { ComposerBottomBar } = loadFooter();
	const stats = createElement("span", { "data-testid": "test-stats" }, "stats");
	const shared = {
		renderLayout: ({ toolbar, statusBar }) => createElement(Fragment, null, toolbar, statusBar),
		sessionId: "s",
		composerAgentMode: "normal",
		voiceControls: null,
		sendControls: null,
		statsLine: stats,
		gitInfo: { current: "dev", branches: ["dev", "main"] },
		branchDisabled: false,
		onSwitchBranch: () => undefined,
		onPickModel: () => undefined,
		onPickPromptTemplate: () => undefined,
		onPickSkill: () => undefined,
		onCompact: () => undefined,
		onChangeMode: () => undefined,
		onCancelPlan: () => undefined,
		onAttachFile: () => undefined,
		onAttachReferenceImage: () => undefined,
	};
	for (const state of [
		{ name: "draft", record: { status: "draft" }, onChangeBackend: () => undefined },
		{ name: "sent", record: { status: "active" } },
		{ name: "history", record: { status: "active", messageCount: 3 } },
	]) {
		const tree = ComposerBottomBar({ ...shared, ...state, backend: "pi" });
		const row = elements(tree).find((node) => node.props?.["data-testid"] === "composer-footer-row");
		const context = row.props.children[0];
		const branch = elements(context).find((node) => node.type?.name === "ComposerBranchSwitcher");
		assert.ok(branch, `${state.name}: Git switcher remains present`);
		assert.equal(branch.props.disabled, false, `${state.name}: Git switcher is not coupled to the conversation lock`);
		assert.equal(
			elements(context).some((node) => node.type?.name === "ComposerBackendPicker"),
			state.name === "draft",
			`${state.name}: only a draft exposes the backend picker`,
		);
		assert.equal(
			elements(context).some((node) => node.type === "button" && node.props.className?.includes(" backend ")),
			state.name !== "draft",
			`${state.name}: current backend remains visible as a read-only marker when locked`,
		);
		assert.ok(elements(row.props.children[1]).includes(stats), `${state.name}: round metrics remain in the right-hand group`);
	}
});

test("branch switching confirms first and respects a busy lock even while confirmation is pending", () => {
	const runtimeSource = loadTsCommonJs("src/shared/composerMetrics.ts");
	assert.ok(runtimeSource.COMPOSER_METRIC_IDS.includes("providerUsage"));
	const loaded = loadFooter();
	const calls = [];
	const props = { gitInfo: { current: "dev", branches: ["dev", "main"] }, onSwitchBranch: (branch) => calls.push(branch) };
	const render = (disabled = false) => {
		loaded.reset();
		return loaded.ComposerBranchSwitcher({ ...props, disabled });
	};
	let tree = render();
	elements(tree)
		.find((node) => node.type === "DropdownMenuItem" && !node.props.disabled)
		.props.onSelect();
	assert.deepEqual(calls, []);
	tree = render();
	const confirm = elements(tree).find((node) => node.type === "ConfirmDialog");
	assert.ok(confirm);
	confirm.props.onConfirm();
	assert.deepEqual(calls, ["main"]);
	tree = render();
	elements(tree)
		.find((node) => node.type === "DropdownMenuItem" && !node.props.disabled)
		.props.onSelect();
	tree = render(true);
	assert.equal(elements(tree).find((node) => node.type === "button").props.disabled, true);
	elements(tree)
		.find((node) => node.type === "ConfirmDialog")
		.props.onConfirm();
	assert.deepEqual(calls, ["main"]);
});

test("ACP model and routing controls stay in the input-card toolbar", () => {
	const { ComposerBottomBar } = loadFooter((...args) => loadTsCommonJs(...args));
	const tree = ComposerBottomBar({
		renderLayout: ({ toolbar, statusBar }) => createElement(Fragment, null, toolbar, statusBar),
		sessionId: "s",
		backend: "acp",
		composerAgentMode: "normal",
		voiceControls: null,
		sendControls: null,
		acpConfig: { options: [], onSet: () => undefined },
		onPickModel: () => undefined,
		onPickPromptTemplate: () => undefined,
		onPickSkill: () => undefined,
		onCompact: () => undefined,
		onChangeMode: () => undefined,
		onCancelPlan: () => undefined,
		onAttachFile: () => undefined,
		onAttachReferenceImage: () => undefined,
		onInsertMention: () => undefined,
		onPaste: () => undefined,
		onSubmit: () => undefined,
	});
	const row = elements(tree).find((node) => node.props?.["data-testid"] === "composer-footer-row");
	const [, right] = row.props.children;
	assert.equal(
		elements(right).some((node) => node.type === "AcpConfigControls" || node.type?.name === "AcpConfigControls"),
		false,
		"ACP controls stay out of the external metrics group",
	);
	assert.equal(elements(tree).filter((node) => node.type === "AcpConfigControls" || node.type?.name === "AcpConfigControls").length, 1, "ACP controls render inside the input-card toolbar");
});

test("底栏把会话控制放在左侧工具组，并将状态与发送控件放在右侧", () => {
	const { ComposerBottomBar } = loadFooter();
	const feishu = createElement("button", { "data-testid": "feishu-trigger" });
	const security = createElement("button", { "data-testid": "security-trigger" });
	const quickMessages = createElement("button", { "data-testid": "quick-messages-trigger" });
	const send = createElement("button", { "data-testid": "send-trigger" });
	const tree = ComposerBottomBar({
		renderLayout: ({ toolbar, statusBar }) => createElement(Fragment, null, toolbar, statusBar),
		composerAgentMode: "normal",
		feishuIndicator: feishu,
		securityControl: security,
		quickMessagesControl: quickMessages,
		voiceControls: null,
		sendControls: send,
		onPickModel: () => undefined,
		onPickPromptTemplate: () => undefined,
		onPickSkill: () => undefined,
		onCompact: () => undefined,
		onChangeMode: () => undefined,
		onCancelPlan: () => undefined,
		onAttachFile: () => undefined,
		onAttachReferenceImage: () => undefined,
	});
	const nodes = elements(tree);
	const left = nodes.find((node) => node.props?.className?.includes("composer-bottom-left"));
	const right = nodes.find((node) => node.props?.className?.includes("composer-bottom-right"));
	assert.ok(left, "left toolbar is rendered");
	assert.ok(right, "right toolbar is rendered");
	for (const control of [feishu, security, quickMessages]) {
		assert.ok(elements(left).includes(control), "session controls remain in the left toolbar group");
	}
	assert.ok(elements(right).includes(send), "send control remains in the right toolbar group");
});

test("添加入口运行时呈现可访问的网格图标按钮", () => {
	const { ComposerBottomBar } = loadFooter();
	const tree = ComposerBottomBar({
		renderLayout: ({ toolbar }) => toolbar,
		composerAgentMode: "normal",
		voiceControls: null,
		sendControls: null,
		onPickModel: () => undefined,
		onPickPromptTemplate: () => undefined,
		onPickSkill: () => undefined,
		onCompact: () => undefined,
		onChangeMode: () => undefined,
		onCancelPlan: () => undefined,
		onAttachFile: () => undefined,
		onAttachReferenceImage: () => undefined,
	});
	const nodes = elements(tree);
	const button = nodes.find((node) => node.props?.["data-testid"] === "composer-add-menu");
	assert.ok(button, "the add-menu trigger is rendered");
	assert.equal(button.props["aria-label"], "app.composerAddTitle");
	assert.ok(
		nodes.some((node) => node.type === "LayoutGrid" && node.props.size === 15),
		"the rendered trigger uses a 15px grid glyph",
	);
});
