import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { TimelineHistoryGap } = loadTsCommonJs("src/renderer/src/components/session/timeline/TimelineLoadBar.tsx");
const description = "这两条消息之间有未显示的历史消息";
const label = "加载更多对话";
const render = (props) => renderToStaticMarkup(createElement(TimelineHistoryGap, { description, ...props }));

test("不能继续翻页时保留缺口说明，不渲染按钮", () => {
	const html = render({ kind: "notice" });
	assert.ok(html.includes(description));
	assert.doesNotMatch(html, /<button\b/);
});

test("有历史可加载时提供按钮，加载期间禁用，错误后保留重试", () => {
	const load = () => {};
	const idle = render({ kind: "loadable", load, label, loading: false, error: "读取失败" });
	assert.match(idle, /<button\b[^>]*data-testid="timeline-gap-load"/);
	assert.ok(idle.includes(label));
	assert.match(idle, /title="读取失败"/);
	assert.doesNotMatch(idle, /<button\b[^>]*\sdisabled=""/);
	assert.match(render({ kind: "loadable", load, label, loading: true }), /<button\b[^>]*\sdisabled=""/);
});
