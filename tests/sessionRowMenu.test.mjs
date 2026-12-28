import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

// 菜单判定与「行内删除按钮是否出现」共用真实的 getBoundSidebarRuntimeAgent（不 mock 谓词，覆盖 error/closed/detached 终态边界）。
const { getBoundSidebarRuntimeAgent } = loadTsCommonJs("src/renderer/src/hooks/useSidebarController.ts");
const { openSessionRowMenu, shouldShowInlineDraftDelete } = loadTsCommonJs("src/renderer/src/components/sidebar/sessionRowMenu.ts", {
	stubs: {
		"../../hooks/useSidebarController": { getBoundSidebarRuntimeAgent },
	},
});

// vm realm 创建的对象原型与宿主 realm 不同，deepEqual 前先经 JSON 归一到宿主 realm。
const plain = (value) => JSON.parse(JSON.stringify(value));

function makeController({ sessionsByProject = {}, runtimeBySessionId = {}, agents = [] } = {}) {
	const opened = [];
	const catalog = { projects: [], agents, sessionsByProject, runtimeBySessionId };
	return {
		opened,
		catalog,
		controller: {
			catalog,
			openMenu: async (target) => {
				opened.push(target);
			},
		},
	};
}

function makeEvent() {
	let prevented = false;
	return {
		clientX: 120,
		clientY: 240,
		preventDefault: () => {
			prevented = true;
		},
		wasPrevented: () => prevented,
	};
}

test("分组内新建的草稿会话（无 filePath、无 runtime）打开 draft 菜单而不是弹不出来的 session 菜单", () => {
	const draft = { id: "draft-1", projectId: "p1", title: "PiDeck agent", status: "draft", updatedAt: 1 };
	const { controller, opened } = makeController({ sessionsByProject: { p1: [draft] } });
	const event = makeEvent();

	openSessionRowMenu(controller, event, "p1", "draft-1");

	assert.equal(event.wasPrevented(), true);
	assert.deepEqual(plain(opened), [{ kind: "draft", projectId: "p1", sessionId: "draft-1", x: 120, y: 240 }]);
});

test("draft 菜单定位到记录所在的 catalog 桶 projectId（即使调用方传了外层容器 projectId）", () => {
	const draft = { id: "draft-x", projectId: "p-owner", title: "ACP tool", status: "draft", backend: "acp", updatedAt: 1 };
	const { controller, opened } = makeController({ sessionsByProject: { "p-owner": [draft] } });

	openSessionRowMenu(controller, makeEvent(), "p-container", "draft-x", false);

	assert.deepEqual(plain(opened), [{ kind: "draft", projectId: "p-owner", sessionId: "draft-x", x: 120, y: 240 }]);
});

test("跨项目子项打开普通会话菜单时按记录所在桶 projectId 解析（不被外层父项目桶挡住）", () => {
	const child = { id: "child-1", projectId: "p-child", title: "跨项目子会话", status: "ready", filePath: "/tmp/child.jsonl", updatedAt: 1 };
	const { controller, opened } = makeController({ sessionsByProject: { "p-child": [child] } });

	openSessionRowMenu(controller, makeEvent(), "p-parent", "child-1", false);

	assert.deepEqual(plain(opened), [{ kind: "session", projectId: "p-child", sessionId: "child-1", pinnable: false, x: 120, y: 240 }]);
});

test("草稿终态 runtime（error / closed / detached）不走 live Agent 菜单，仍走 draft 菜单保留关闭与删除出口", () => {
	for (const status of ["error", "closed", "detached"]) {
		const draft = { id: `d-${status}`, projectId: "p1", title: "PiDeck agent", status: "draft", updatedAt: 1 };
		const { controller, opened } = makeController({
			sessionsByProject: { p1: [draft] },
			runtimeBySessionId: { [draft.id]: { agentId: `agent-${status}`, status } },
			agents: [{ id: `agent-${status}`, status, title: "a" }],
		});

		openSessionRowMenu(controller, makeEvent(), "p1", draft.id);

		assert.deepEqual(plain(opened), [{ kind: "draft", projectId: "p1", sessionId: draft.id, x: 120, y: 240 }], `status=${status}`);
	}
});

test("有 live runtime 的草稿打开 Agent 菜单（其删除项对草稿同样走 deleteDraft）", () => {
	const draft = { id: "draft-live", projectId: "p1", title: "PiDeck agent", status: "draft", updatedAt: 1 };
	const { controller, opened } = makeController({
		sessionsByProject: { p1: [draft] },
		runtimeBySessionId: { "draft-live": { agentId: "agent-1", status: "running" } },
		agents: [{ id: "agent-1", status: "running", title: "running" }],
	});

	openSessionRowMenu(controller, makeEvent(), "p1", "draft-live");

	assert.deepEqual(plain(opened), [{ kind: "agent", agentId: "agent-1", pinnable: true, x: 120, y: 240 }]);
});

test("普通历史会话仍走 session 菜单并透传 pinnable", () => {
	const history = { id: "s1", projectId: "p1", title: "历史会话", status: "ready", filePath: "/tmp/s1.jsonl", updatedAt: 1 };
	const { controller, opened } = makeController({ sessionsByProject: { p1: [history] } });

	openSessionRowMenu(controller, makeEvent(), "p1", "s1", false);

	assert.deepEqual(plain(opened), [{ kind: "session", projectId: "p1", sessionId: "s1", pinnable: false, x: 120, y: 240 }]);
});

test("行内垃圾桶只给无 live runtime 的草稿：带 live runtime 的草稿与历史会话保留「⋯」菜单入口", () => {
	const draft = { id: "d1", status: "draft" };
	const history = { id: "s1", status: "ready" };
	const noRuntimeCatalog = { projects: [], agents: [], sessionsByProject: {}, runtimeBySessionId: {} };
	const liveRuntimeCatalog = {
		projects: [],
		agents: [{ id: "a1", status: "running" }],
		sessionsByProject: {},
		runtimeBySessionId: { d1: { agentId: "a1", status: "running" } },
	};

	assert.equal(shouldShowInlineDraftDelete(draft, noRuntimeCatalog), true);
	assert.equal(shouldShowInlineDraftDelete(draft, liveRuntimeCatalog), false);
	assert.equal(shouldShowInlineDraftDelete(history, noRuntimeCatalog), false);
});
