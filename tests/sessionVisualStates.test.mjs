import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

const timelineStyles = readFileSync("src/renderer/src/styles/timeline.css", "utf8");
const events = readFileSync("src/renderer/src/components/session/TimelineEventCards.tsx", "utf8");
const surface = readFileSync("src/renderer/src/components/session/SurfaceComponents.tsx", "utf8");

test("responding indicator reserves stable space across status changes", () => {
	assert.match(events, /data-kind=\{kind\}/);
	// 容器改为无框融入消息流：不得有 border/背景/固定宽度
	assert.doesNotMatch(timelineStyles, /\.responding-indicator\{[\s\S]*?border:/);
	assert.doesNotMatch(timelineStyles, /\.responding-indicator\{[\s\S]*?background:/);
	// 容器内部改为 beUI ReasoningText（自带最长短语占位防宽度跳动）
	assert.match(events, /ReasoningText/);
	// 状态条挂在 composer 卡片列顶部：1px 横向光学补偿与卡片内文字列对齐，不额外叠垂直 padding
	assert.match(events, /className="responding-indicator[^"]*\bmx-px\b[^"]*\bpx-3\b[^"]*"/);
	assert.doesNotMatch(events, /className="responding-indicator[^"]*\bpy-(?!0\b)[^"]*"/);
	assert.doesNotMatch(timelineStyles.match(/\.responding-indicator\s*\{[^}]*\}/)?.[0] ?? "", /padding:\s*0/, "legacy 规则不再重置间距，交给组件 utility");
});

test("responding indicator never exceeds the chat column and keeps tips behind a compact trigger", () => {
	const indicator = timelineStyles.match(/\.responding-indicator\s*\{[^}]*\}/)?.[0] ?? "";
	assert.match(indicator, /max-width:\s*100%/, "容器限宽到所在内容列（与消息列/输入框同宽）");
	assert.match(indicator, /min-width:\s*0/, "容器允许收缩，不把父级撑宽");
	assert.doesNotMatch(indicator, /flex-direction:\s*column/, "状态与提示同行，不额外占一行高度");
	// 每个参与收缩的 flex 子项都要能收缩到内容以下，否则 min-content 会把整行撑出列宽
	const status = timelineStyles.match(/\.responding-status\s*\{[^}]*\}/)?.[0] ?? "";
	const suffix = timelineStyles.match(/\.responding-suffix\s*\{[^}]*\}/)?.[0] ?? "";
	assert.match(status, /min-width:\s*0/);
	assert.match(suffix, /min-width:\s*0/);
	assert.match(suffix, /overflow:\s*hidden/);
	// 时间后缀比主状态先收窄
	const shrink = (block) => Number(block.match(/flex-shrink:\s*([\d.]+)/)?.[1] ?? 1);
	assert.ok(shrink(suffix) > shrink(status), "主状态文案最后缩");
	// 组件把契约类名挂到了真实 flex 子项上
	assert.match(events, /<ReasoningText[\s\S]{0,900}?className="responding-status text-control leading-6"/);
	assert.match(events, /className="responding-suffix text-control leading-6"/);
	// 九点与卡片 14px 图标同槽位（点阵略收，降低视觉重量），状态文字与卡片标题起点一致
	assert.match(events, /<span className="inline-flex size-3\.5 shrink-0 items-center justify-center">[\s\S]{0,200}?variant="dot-matrix" size=\{11\}/);
	let hidden = false;
	const load = createTsSandbox({
		stubs: {
			jotai: { useAtomValue: () => hidden },
			"../../atoms": { respondingTipsHiddenAtom: {} },
			"../../hooks/useShortcutBindings": { useShortcutBindings: () => ({ platform: "win32" }) },
			"../../i18n": { t: (key) => key },
			"./sessionFeatureTips": { SESSION_FEATURE_TIPS: [{ textKey: "example.tip" }] },
		},
	});
	const { TooltipProvider } = load("src/renderer/src/components/ui-shadcn/tooltip.tsx");
	const { RespondingTips } = load("src/renderer/src/components/session/RespondingTips.tsx");
	const render = () => renderToStaticMarkup(createElement(TooltipProvider, null, createElement(RespondingTips)));
	const html = render();
	assert.match(html, /<button[^>]*aria-label="settings.modules.respondingTips"/);
	assert.match(html, /ml-auto[^"]*w-7 shrink-0/);
	assert.match(html, /lucide-lightbulb/);
	assert.doesNotMatch(html, /example.tip|border-l/, "未展开时提示正文和分隔线都不占行宽");
	hidden = true;
	assert.equal(render(), "");
});

test("starting state has a distinct indicator before response states", () => {
	assert.match(events, /isStarting\?: boolean/);
	assert.match(events, /deriveRespondingKind/);
	assert.match(timelineStyles, /data-kind="starting"/);
	// 状态色仍区分（作用于前置指示器 currentColor）
	assert.match(timelineStyles, /\[data-kind="starting"\][\s\S]*color: var\(--color-warning/);
});
test("reduced motion keeps response state readable without animation", () => {
	assert.match(timelineStyles, /@media \(prefers-reduced-motion: reduce\)/);
	assert.match(timelineStyles, /animation:\s*none !important/);
	assert.match(timelineStyles, /transition:\s*none !important/);
	// 动画降级由 beUI ReasoningText 内部 useReducedMotion 处理（官方组件自带）
	const reasoning = readFileSync("src/renderer/src/components/agents/loading-states/reasoning-text.tsx", "utf8");
	assert.match(reasoning, /useReducedMotion/);
	assert.match(reasoning, /reduce/);
});

test("empty state exposes whether a project can be created", () => {
	assert.match(surface, /data-empty-state=\{props\.hasProject \? "project" : "no-project"\}/);
	assert.match(surface, /app\.emptyProjectTitleLead/);
	assert.match(surface, /app\.emptyNoProject/);
	assert.doesNotMatch(surface, /empty-state-cta/);
});
