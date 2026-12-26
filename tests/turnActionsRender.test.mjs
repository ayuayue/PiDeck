import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

// 真实渲染 TurnRowActions 组件（用轻量 Button / CopyMenu 桩隔离重依赖），
// 断言用户可见的按钮集合、顺序与新分叉 SVG 输出——测渲染结果而非源码文本。
const load = createTsSandbox({
	stubs: {
		"../../../i18n": { t: (key) => key },
		"../../ui-shadcn/button": {
			Button: (props) => createElement("button", { type: props.type ?? "button", title: props.title, "aria-label": props["aria-label"], "data-turn-action": props["data-turn-action"], className: props.className }, props.children),
		},
		"../SurfaceComponents": {
			CopyMenu: () => createElement("button", { "data-testid": "copy-menu" }, "copy"),
		},
	},
});
const { TurnRowActions } = load("src/renderer/src/components/session/turn/TurnRowActions.tsx");
const { ForkBranchIcon } = load("src/renderer/src/components/session/ForkBranchIcon.tsx");

const baseProps = {
	replyText: "最终回答正文",
	containsImageGen: false,
	resolvePlainText: () => "最终回答正文",
	targetRef: { current: null },
	replyFavorited: false,
	replyMessageId: "msg-1",
	showDuration: true,
	duration: 6500,
	showTurnModel: true,
	turnModel: { provider: "pi", modelId: "test-model" },
};

function renderActions(extra = {}) {
	return renderToStaticMarkup(createElement(TurnRowActions, { ...baseProps, ...extra }));
}

test("TurnRowActions 精简后顺序：复制 → 分叉(新箭头) → 收藏 → 多选分享 → 删除 → 耗时/模型，且无编辑正文图标", () => {
	const html = renderActions({
		onForkReply: () => {},
		onFavoriteReply: () => {},
		onEnterMultiSelect: () => {},
		onDeleteReply: () => {},
	});
	// 新分叉图标（自定义向上+左分箭头 SVG path）出现，且在星标之前（紧跟复制）
	assert.match(html, /M15 20V4m-3 3 3-3 3 3/);
	const forkIdx = html.indexOf('data-turn-action="fork-reply"');
	const starIdx = html.indexOf("lucide-star");
	const shareIdx = html.indexOf("lucide-share");
	const trashIdx = html.indexOf("lucide-trash");
	assert.ok(forkIdx > 0 && starIdx > forkIdx && shareIdx > starIdx && trashIdx > shareIdx, "action order must be fork -> star -> share -> trash");
	assert.ok(html.indexOf('data-testid="copy-menu"') < forkIdx, "copy menu renders before fork");
	// 不再渲染 SquarePen 编辑正文按钮
	assert.doesNotMatch(html, /square-pen/);
	// 耗时与模型名照常显示
	assert.match(html, /test-model/);
	assert.match(html, /lucide-clock/);
});

test("TurnRowActions 未提供 onForkReply 时不显示分叉（如 ACP 后端）；未提供删除时不显示删除", () => {
	const html = renderActions({ onFavoriteReply: () => {} });
	assert.doesNotMatch(html, /fork-reply/);
	assert.doesNotMatch(html, /lucide-trash/);
	assert.match(html, /lucide-star/);
});

test("pending 期间整组替换为 spinner 状态，不渲染动作按钮", () => {
	const html = renderActions({ onForkReply: () => {}, pendingKind: "delete" });
	assert.match(html, /role="status"/);
	assert.doesNotMatch(html, /fork-reply/);
});

test("ForkBranchIcon 默认尺寸与 stroke 参数与同行 14px 图标一致", () => {
	const html = renderToStaticMarkup(createElement(ForkBranchIcon));
	assert.match(html, /width="14" height="14"/);
	assert.match(html, /viewBox="0 0 24 24"/);
	assert.match(html, /stroke="currentColor"/);
});
