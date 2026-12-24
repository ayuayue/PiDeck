import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider, atom, createStore } from "jotai";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function renderOverview({ records = {}, runtimes = {}, props = {} } = {}) {
	const recordsAtom = atom(records);
	const runtimesAtom = atom(runtimes);
	const requestedTabAtom = atom(null);
	const { SessionOverviewPanel } = loadTsCommonJs("src/renderer/src/components/session/SessionOverviewPanel.tsx", {
		stubs: {
			"../../atoms": { sessionRecordsAtom: recordsAtom, sessionRuntimeByIdAtom: runtimesAtom },
			"../../atoms/right-sidebar-atoms": { sessionStatusRequestedTabAtom: requestedTabAtom },
			"../../i18n": { t: (key, params) => (params ? `${key}:${Object.values(params).join(",")}` : key) },
			"../../lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
			"../ui-shadcn/button": { Button: (buttonProps) => createElement("button", { type: "button", "aria-label": buttonProps["aria-label"], title: buttonProps.title, onClick: buttonProps.onClick }, buttonProps.children) },
			"./SessionSourceBadge": { SessionBackendMark: () => null },
			"./SessionTodoStrip": {
				TodoItemRow: ({ item }) => createElement("li", null, item.title),
				progressLabel: (items) => `todo-progress:${items.length}`,
				todoWidgetsToItems: () => [],
				useSessionTodoSources: () => [],
			},
			"./SessionSubagentsStrip": { useSessionSubagentList: () => ({ isDsh: false, agentId: undefined, entries: [], dshEntries: [], total: 0, running: 0, hasAcpEntries: false, loading: false }) },
			"./SessionContextMeter": { contextOccupancy: (state) => (state?.contextPercent != null ? { percent: state.contextPercent, usedTokens: state.contextTokens, contextWindow: state.contextWindow } : null), formatTokens: (value) => `${value}` },
			"./TimelineFormat": { formatPercent: (value) => String(Math.round(value)) },
			"./statusPanel/sessionStatusPanelModel": { todoProgressBadge: () => "1/2" },
		},
	});
	const store = createStore();
	return renderToStaticMarkup(createElement(Provider, { store }, createElement(SessionOverviewPanel, props)));
}

test("无会话时概要页显示空态说明，不渲染分组", () => {
	const html = renderOverview();
	assert.match(html, /data-testid="session-overview-panel"/);
	assert.match(html, /sessionOverview\.noSession/);
	assert.doesNotMatch(html, /sessionOverview\.directory/);
});

test("有会话时概要页渲染目录、上下文、待办、子代理与后台任务五组信息", () => {
	const html = renderOverview({
		records: {
			s1: { id: "s1", projectId: "p1", title: "当前会话", status: "active", updatedAt: 100 },
			bg: { id: "bg", projectId: "p1", title: "后台正在跑的任务", status: "active", updatedAt: 200 },
		},
		runtimes: {
			s1: { runtimeGeneration: 1, status: "running", updatedAt: 100, state: { contextPercent: 78, contextTokens: 78000, contextWindow: 100000, modelName: "Test Model" } },
			bg: { runtimeGeneration: 1, status: "running", updatedAt: 200 },
		},
		props: {
			sessionId: "s1",
			activeProject: { id: "p1", name: "pi-desktop", path: "D:/project/github/pi-desktop" },
			gitBranch: "dev",
			topLevelFiles: [
				{ name: "src", relativePath: "src", type: "directory" },
				{ name: "package.json", relativePath: "package.json", type: "file" },
			],
			enableGit: true,
		},
	});
	for (const key of ["sessionOverview.directory", "sessionOverview.context", "sessionOverview.todo", "sessionOverview.subagents", "sessionOverview.background"]) {
		assert.match(html, new RegExp(key), key);
	}
	assert.match(html, /D:\/project\/github\/pi-desktop/);
	assert.match(html, /sessionContext\.used:78/);
	assert.match(html, /bg-warning/);
	assert.match(html, /后台正在跑的任务/);
	assert.doesNotMatch(html, /sessionOverview\.emptyBackground/);
	assert.match(html, /sessionTodo\.empty/);
	assert.match(html, /sessionSubagents\.empty/);
});
