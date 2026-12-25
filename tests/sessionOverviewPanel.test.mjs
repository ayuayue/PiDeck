import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider, atom, createStore } from "jotai";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function renderOverview({ records = {}, runtimes = {}, messages = [], todoItems = [], subagents = [], props = {} } = {}) {
	const recordsAtom = atom(records);
	const runtimesAtom = atom(runtimes);
	const messageList = typeof messages === "number" ? new Array(messages).fill({}) : messages;
	const messagesAtom = atom(messageList.length ? { messages: messageList } : undefined);
	const { SessionOverviewPanel } = loadTsCommonJs("src/renderer/src/components/session/SessionOverviewPanel.tsx", {
		stubs: {
			"../../atoms": { sessionRecordsAtom: recordsAtom, sessionRuntimeByIdAtom: runtimesAtom, sessionMessageCacheBySessionIdAtomFamily: () => messagesAtom },
			"../../desktopApi": {
				desktopApi: {
					clipboard: { writeText: async () => true },
					files: { open: async () => "" },
				},
			},
			"../../i18n": { t: (key, params) => (params ? `${key}:${Object.values(params).join(",")}` : key) },
			"../../lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
			"../ui-shadcn/button": { Button: (buttonProps) => createElement("button", { type: "button", "aria-label": buttonProps["aria-label"], title: buttonProps.title, onClick: buttonProps.onClick }, buttonProps.children) },
			"./SessionSourceBadge": { SessionBackendMark: () => null },
			"./SessionTodoStrip": {
				TodoItemRow: ({ item }) => createElement("li", null, item.title),
				progressLabel: (items) => `todo-progress:${items.length}`,
				todoWidgetsToItems: () => todoItems,
				useSessionTodoSources: () => [],
			},
			"./SessionSubagentsStrip": { useSessionSubagentList: () => ({ isDsh: false, agentId: undefined, entries: subagents, dshEntries: [], total: subagents.length, running: 0, hasAcpEntries: false, loading: true }) },
			"./SessionContextMeter": { contextOccupancy: (state) => (state?.contextPercent != null ? { percent: state.contextPercent, usedTokens: state.contextTokens, contextWindow: state.contextWindow } : null), formatTokens: (value) => `${value}` },
			"./TimelineFormat": { formatPercent: (value) => String(Math.round(value)) },
			"./LiveDuration": { LiveDuration: () => null },
		},
	});
	const store = createStore();
	return renderToStaticMarkup(createElement(Provider, { store }, createElement(SessionOverviewPanel, props)));
}

const toolMessage = (id, meta, extra = {}) => ({
	id,
	agentId: "a1",
	role: "tool",
	text: meta.toolName ?? "tool",
	timestamp: 1000,
	meta: { status: "done", toolCallId: id, ...meta },
	...extra,
});

test("无会话时概要页显示极简空态说明，不渲染分组与冗余副标题", () => {
	const html = renderOverview();
	assert.match(html, /data-testid="session-overview-panel"/);
	assert.match(html, /sessionOverview\.title/);
	assert.match(html, /sessionOverview\.noSession/);
	assert.doesNotMatch(html, /sessionOverview\.eyebrow/);
	assert.doesNotMatch(html, /sessionOverview\.subtitle/);
	assert.doesNotMatch(html, /sessionOverview\.directory/);
});

test("有会话时概要页渲染目录、上下文、待办、子代理与后台任务五组信息", () => {
	const html = renderOverview({
		records: {
			s1: { id: "s1", projectId: "p1", title: "当前会话", status: "active", updatedAt: 100, filePath: "D:/project/java/T6/.pi/sessions/s1.jsonl" },
			bg: { id: "bg", projectId: "p1", title: "后台正在跑的其它会话", status: "active", updatedAt: 200 },
		},
		runtimes: {
			s1: { runtimeGeneration: 1, status: "running", updatedAt: 100, state: { contextPercent: 78, contextTokens: 78000, contextWindow: 100000, modelName: "Test Model" } },
			bg: { runtimeGeneration: 1, status: "running", updatedAt: 200 },
		},
		messages: [toolMessage("run-tool", { toolName: "read", status: "running", args: { path: "src/app.ts" }, startedAt: 1_500 }), toolMessage("bg-cmd", { toolName: "bash", status: "done", args: { description: "本地预览服务", command: "npm run dev" }, startedAt: 1_400 }, { text: "bash: started background job job-7" })],
		props: {
			sessionId: "s1",
			activeProject: { id: "p1", name: "pi-desktop", path: "D:/project/github/pi-desktop" },
			gitBranch: "dev",
			enableGit: true,
		},
	});
	for (const key of ["sessionOverview.directory", "sessionOverview.context", "sessionOverview.todo", "sessionOverview.subagents", "sessionOverview.background"]) {
		assert.match(html, new RegExp(key), key);
	}
	assert.match(html, /当前会话/);
	assert.match(html, /Test Model/);
	assert.match(html, />dev</);
	assert.match(html, /role="progressbar"/);
	assert.match(html, /aria-valuenow="78"/);
	assert.match(html, />78%</);
	assert.doesNotMatch(html, /sessionOverview\.eyebrow/, "有会话时顶部直出会话身份，不重复抽屉 tab 标题");
	assert.doesNotMatch(html, /sessionOverview\.subtitle/);
	assert.match(html, /D:\/project\/github\/pi-desktop/);
	assert.match(html, /D:\/project\/java\/T6\/\.pi\/sessions\/s1\.jsonl/);
	assert.equal((html.match(/aria-label="sessionOverview\.openDir[^"]*"/g) ?? []).length, 1, "项目目录可一键打开");
	assert.equal((html.match(/aria-label="common\.open[^"]*"/g) ?? []).length, 1, "会话文件可一键打开");
	assert.equal((html.match(/aria-label="common\.copy[^"]*"/g) ?? []).length, 2, "项目目录与会话目录都可一键复制");
	assert.match(html, /sessionContext\.used:78/);
	assert.match(html, /npm run dev/);
	assert.match(html, /src\/app\.ts/);
	assert.doesNotMatch(html, /sessionSubagents\.status\.running/, "后台任务只列命令，不宣称运行中状态");
	assert.doesNotMatch(html, /sessionOverview\.jobId:/);
	assert.doesNotMatch(html, /后台正在跑的其它会话/, "其它会话的运行状态不应出现在本会话概览的后台任务里");
	assert.doesNotMatch(html, /sessionOverview\.emptyBackground/);
	assert.match(html, /sessionTodo\.empty/);
	assert.match(html, /sessionSubagents\.empty/);
	assert.doesNotMatch(html, /sessionSubagents\.loading/, "概览子代理空态不闪「加载中…」");
});

test("未启动时给出等待刷新提示，并展示已加载消息数作为部分指标", () => {
	const html = renderOverview({
		records: { s1: { id: "s1", projectId: "p1", title: "未启动会话", status: "active", updatedAt: 100 } },
		messages: 12,
		props: { sessionId: "s1", activeProject: { id: "p1", name: "pi-desktop", path: "D:/project/github/pi-desktop" }, enableGit: true },
	});
	assert.match(html, /sessionOverview\.contextWait/);
	assert.match(html, /sessionOverview\.messagesLoaded:12/);
	assert.match(html, /sessionOverview\.sessionDirUnavailable/);
	assert.match(html, /sessionOverview\.subagentsWait/);
	assert.match(html, /sessionOverview\.emptyBackground/);
});

test("没有 runtime 时不把消息里的 running 工具显示成后台任务", () => {
	const html = renderOverview({
		records: { s1: { id: "s1", projectId: "p1", title: "历史会话", status: "active", updatedAt: 100 } },
		messages: [toolMessage("stale", { toolName: "bash", status: "running", args: { command: "npm run dev" }, startedAt: 1_000 })],
		props: { sessionId: "s1", activeProject: { id: "p1", name: "pi-desktop", path: "D:/project/github/pi-desktop" }, enableGit: true },
	});
	assert.match(html, /sessionOverview\.emptyBackground/);
	assert.doesNotMatch(html, /npm run dev/);
});

test("超长后台命令只显示一次并限制在单行截断容器内，滚动区不横向溢出也不做滚动锚定", () => {
	const command = "ls -lh C:/Users/14012/.pi/agent/sessions/~D-project/java/T6-2.0.7.3/.pi/sessions/2026-12-25.jsonl";
	const html = renderOverview({
		records: { s1: { id: "s1", projectId: "p1", title: "当前会话", status: "active", updatedAt: 100 } },
		runtimes: { s1: { runtimeGeneration: 1, status: "running", updatedAt: 100, state: {} } },
		messages: [toolMessage("bg-long", { toolName: "bash", status: "done", args: { command, description: command, run_in_background: true }, startedAt: 1_000 })],
		props: { sessionId: "s1", activeProject: { id: "p1", name: "pi-desktop", path: "D:/project/github/pi-desktop" }, enableGit: true },
	});
	assert.match(html, /overflow-x-hidden/);
	assert.match(html, /\[overflow-anchor:none\]/);
	assert.doesNotMatch(html, /flex-wrap/, "后台任务行不允许换行或溢出抽屉");
	const escaped = command.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	assert.equal((html.match(new RegExp(`>${escaped}<`, "g")) ?? []).length, 1, "命令与说明重复时不重复渲染");
	assert.match(html, new RegExp(`title="${escaped}"[^>]*>${escaped}<`));
});

test("待办、子代理、后台任务超出预览上限时各自给出「还有 N 项」展开入口且默认隐藏剩余项", () => {
	const todoItems = Array.from({ length: 6 }, (_, index) => ({ id: `todo-${index}`, title: `待办项-${index}`, status: "pending" }));
	const subagents = Array.from({ length: 5 }, (_, index) => ({ id: `sub-${index}`, description: `子代理-${index}`, type: "explore", status: "completed" }));
	const messages = Array.from({ length: 8 }, (_, index) => toolMessage(`bg-${index}`, { toolName: "bash", status: "done", args: { command: `cmd-${index}`, run_in_background: true }, startedAt: 100 + index }));
	const html = renderOverview({
		records: { s1: { id: "s1", projectId: "p1", title: "当前会话", status: "active", updatedAt: 100 } },
		runtimes: { s1: { runtimeGeneration: 1, status: "running", updatedAt: 100, state: {} } },
		todoItems,
		subagents,
		messages,
		props: { sessionId: "s1", activeProject: { id: "p1", name: "pi-desktop", path: "D:/project/github/pi-desktop" }, enableGit: true },
	});
	assert.equal((html.match(/sessionOverview\.moreCount:/g) ?? []).length, 3, "三组都有「还有 N 项」入口");
	assert.match(html, /sessionOverview\.moreCount:2/, "待办 6-4=2");
	assert.match(html, /sessionOverview\.moreCount:2/, "子代理 5-3=2");
	assert.match(html, /sessionOverview\.moreCount:2/, "后台任务 8-6=2");
	assert.doesNotMatch(html, /待办项-4/);
	assert.doesNotMatch(html, /子代理-3/);
	assert.doesNotMatch(html, /cmd-0/, "按开始时间倒序后最旧两条应被折叠");
});
