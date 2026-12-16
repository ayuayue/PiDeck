import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const state = loadTsCommonJs("src/renderer/src/components/workbench/connectedWorkbenchState.ts");
const contract = loadTsCommonJs("src/shared/types/remoteWorkbench.ts");

const { readWorkbenchHosts, readWorkbenchProjects, readWorkbenchSessions, readWorkbenchHistory, readWorkbenchThrownCode, projectsForRemoteDirectory, localWorkbenchProjects, sessionsForRemoteProject, sessionsForLocalProject, createWorkbenchGenerationFence } = state;

const { CONNECTED_WORKBENCH_CAPABILITY_ORDER, connectedWorkbenchCapabilitiesFor } = contract;
const plain = (value) => JSON.parse(JSON.stringify(value));
const same = (actual, expected, message) => assert.deepEqual(plain(actual), plain(expected), message);

function host(overrides = {}) {
	return { id: "host-a", label: "Office Mac", sshHost: "mac.local", verified: true, disabled: false, ...overrides };
}

function remoteProject(overrides = {}) {
	return { id: "p-remote", name: "Remote app", locator: { kind: "ssh", hostId: "host-a", remotePath: "/srv/app" }, ...overrides };
}

function localProject(overrides = {}) {
	return { id: "p-local", name: "Local app", path: "C:/work/app", kind: "chat", ...overrides };
}

function session(overrides = {}) {
	return {
		id: "s-1",
		projectId: "p-remote",
		title: "Fix build",
		source: "pi",
		environment: "native",
		messageCount: 2,
		status: "active",
		preview: "hello",
		updatedAt: 1_700_000_000_000,
		createdAt: 1_700_000_000_000,
		locator: { kind: "ssh", hostId: "host-a", remoteSessionId: "remote-1" },
		...overrides,
	};
}

function message(overrides = {}) {
	return { id: "m-1", agentId: "agent", role: "assistant", text: "Done", timestamp: 1_700_000_000_000, ...overrides };
}

test("远程能力默认只读：发送、运行、终端、写文件、Git、删除全部关闭", () => {
	const remote = connectedWorkbenchCapabilitiesFor("remote");
	for (const key of ["browseDirectories", "listProjects", "readSessions", "readHistory"]) assert.equal(remote[key], true, key);
	for (const key of ["sendMessage", "runRuntime", "terminal", "writeFiles", "git", "deleteData"]) assert.equal(remote[key], false, key);
	assert.deepEqual([...CONNECTED_WORKBENCH_CAPABILITY_ORDER].sort(), Object.keys(remote).sort());
	const local = connectedWorkbenchCapabilitiesFor("local");
	for (const key of Object.keys(remote)) assert.equal(local[key], true, key);
});

test("主机清单只提供已验证且未禁用的主机，畸形响应不伪装成空列表", () => {
	const ok = readWorkbenchHosts({
		ok: true,
		hosts: [host(), host({ id: "host-b", label: "", sshHost: "b.local" }), host({ id: "host-c", verified: false }), host({ id: "host-d", disabled: true })],
	});
	assert.equal(ok.kind, "ready");
	same(
		ok.hosts.map((item) => item.id),
		["host-a", "host-b"],
	);
	assert.equal(ok.hosts[1].label, "b.local", "空 label 回退到 sshHost");

	same(readWorkbenchHosts({ ok: true, hosts: [] }), { kind: "ready", hosts: [] });
	same(readWorkbenchHosts({ ok: false, code: "REMOTE_FEATURE_DISABLED" }), { kind: "error", code: "REMOTE_FEATURE_DISABLED" });
	assert.equal(readWorkbenchHosts({ ok: false, code: "boom: raw message" }).kind, "rejected");
	assert.equal(readWorkbenchHosts({ ok: false }).kind, "rejected");
	assert.equal(readWorkbenchHosts({ ok: true, hosts: [host(), host()] }).kind, "rejected", "重复 host id 畸形");
	assert.equal(readWorkbenchHosts({ ok: true, hosts: [{ id: "x", label: "X", sshHost: "x", verified: "yes", disabled: false }] }).kind, "rejected");
	assert.equal(readWorkbenchHosts({ ok: true, hosts: "not-array" }).kind, "rejected");
	assert.equal(readWorkbenchHosts(null).kind, "rejected");
});

test("项目清单逐字段收窄并按远程主机+目录子树筛选，本机项目不混入远程选择", () => {
	const raw = [
		localProject(),
		remoteProject(),
		remoteProject({ id: "p-srv", name: "Server", locator: { kind: "ssh", hostId: "host-a", remotePath: "/srv/app/api" } }),
		remoteProject({ id: "p-other-dir", name: "Other", locator: { kind: "ssh", hostId: "host-a", remotePath: "/srv/other" } }),
		remoteProject({ id: "p-host-b", name: "B", locator: { kind: "ssh", hostId: "host-b", remotePath: "/srv/app" } }),
	];
	const parsed = readWorkbenchProjects(raw);
	assert.equal(parsed.kind, "ready");
	same(
		localWorkbenchProjects(parsed.value).map((project) => project.id),
		["p-local"],
	);
	const atApp = projectsForRemoteDirectory(parsed.value, "host-a", "/srv/app").map((project) => project.id);
	same(atApp, ["p-remote", "p-srv"], "含子目录项目，不含同前缀兄弟目录或别的主机");
	same(
		projectsForRemoteDirectory(parsed.value, "host-a", "/srv/app/").map((project) => project.id),
		["p-remote", "p-srv"],
		"尾斜杠归一化",
	);
	same(
		projectsForRemoteDirectory(parsed.value, "host-a", "/srv").map((project) => project.id),
		["p-remote", "p-srv", "p-other-dir"],
	);
	same(
		projectsForRemoteDirectory(parsed.value, "host-a", "/").map((project) => project.id),
		["p-remote", "p-srv", "p-other-dir"],
	);
	same(
		projectsForRemoteDirectory(parsed.value, "host-a", "").map((project) => project.id),
		["p-remote", "p-srv", "p-other-dir"],
	);

	for (const bad of [null, {}, [{ id: "x", name: "X" }], [{ id: "x", name: "X", path: "C:/x", locator: { kind: "ssh", hostId: "h" } }], [{ id: "x", name: "X", path: "C:/x", locator: { kind: "wsl", hostId: "h" } }], [{ id: "", name: "X", path: "C:/x" }]]) {
		assert.equal(readWorkbenchProjects(bad).kind, "rejected", JSON.stringify(bad));
	}
});

test("会话清单校验结构并按远程主机/本机范围筛选，坏条目让整次读取拒绝", () => {
	const parsed = readWorkbenchSessions([session(), session({ id: "s-local", projectId: "p-local", locator: { kind: "local", environment: "native" } }), session({ id: "s-host-b", locator: { kind: "ssh", hostId: "host-b", remoteSessionId: "r2" } }), session({ id: "s-other-project", projectId: "p-remote-2" })]);
	assert.equal(parsed.kind, "ready");
	same(
		sessionsForRemoteProject(parsed.value, "host-a", "p-remote").map((item) => item.id),
		["s-1"],
	);
	same(
		sessionsForLocalProject(parsed.value, "p-local").map((item) => item.id),
		["s-local"],
	);

	for (const bad of [null, {}, [session({ id: "" })], [session({ messageCount: -1 })], [session({ updatedAt: "now" })], [session({ status: "unknown" })], [session({ locator: { kind: "ssh" } })], [session({ locator: "local" })], [session({ locator: { kind: "mystery" } })]]) {
		assert.equal(readWorkbenchSessions(bad).kind, "rejected", JSON.stringify(bad));
	}
});

test("历史：空页、不可用态与畸形响应三者可区分，坏数据不会显示成空会话", () => {
	const empty = readWorkbenchHistory({ messages: [], total: 0, nextBefore: null });
	assert.equal(empty.kind, "ready");
	assert.equal(empty.page.messages.length, 0);
	assert.equal(empty.page.nextBefore, null);

	const page = readWorkbenchHistory({
		messages: [message(), message({ id: "m-2", role: "user", text: "Hi", thinking: "plan" })],
		total: 4,
		nextBefore: 2,
	});
	assert.equal(page.kind, "ready");
	assert.equal(page.page.nextBefore, 2);
	assert.equal(page.page.messages[1].thinking, "plan");

	same(readWorkbenchHistory({ messages: [], total: 0, nextBefore: 0, unavailable: "dsh-host-stopped" }), {
		kind: "unavailable",
		reason: "dsh-host-stopped",
	});

	for (const bad of [
		null,
		{},
		{ messages: [], total: 0, nextBefore: null, unavailable: 5 },
		{ messages: "nope", total: 0, nextBefore: null },
		{ messages: [], total: -1, nextBefore: null },
		{ messages: [], total: 0, nextBefore: "0" },
		{ messages: [message({ role: "narrator" })], total: 1, nextBefore: null },
		{ messages: [message({ text: 1 })], total: 1, nextBefore: null },
		{ messages: [message({ timestamp: Number.NaN })], total: 1, nextBefore: null },
	]) {
		assert.equal(readWorkbenchHistory(bad).kind, "rejected", JSON.stringify(bad));
	}
});

test("generation fence 作废旧代次结果；错误码只接受稳定码", () => {
	const fence = createWorkbenchGenerationFence();
	const first = fence.begin();
	assert.equal(fence.isCurrent(first), true);
	const second = fence.begin();
	assert.equal(fence.isCurrent(first), false);
	assert.equal(fence.isCurrent(second), true);
	fence.invalidate();
	assert.equal(fence.isCurrent(second), false);

	assert.equal(readWorkbenchThrownCode(new Error("SSH_HOST_READY_FAILED")), "SSH_HOST_READY_FAILED");
	assert.equal(readWorkbenchThrownCode(new Error("boom: raw message")), null);
	assert.equal(readWorkbenchThrownCode("NOT_AN_ERROR"), null);
});

test("UI 接线契约：侧栏入口/全应用挂载/代次闸门/只读边界与词典同步", () => {
	const { createWorkbenchGenerationFence } = loadTsCommonJs("src/renderer/src/components/workbench/connectedWorkbenchState.ts");
	assert.equal(typeof createWorkbenchGenerationFence, "function", "远程 UI 使用可运行的生产代次隔离器");
	const dialog = readFileSync("src/renderer/src/components/workbench/ConnectedWorkbenchDialog.tsx", "utf8");
	const sidebar = readFileSync("src/renderer/src/components/sidebar/SidebarContent.tsx", "utf8");
	const overlays = readFileSync("src/renderer/src/components/workbench/WorkbenchAppOverlays.tsx", "utf8");
	const zhCn = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const enUs = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
	const zhTw = readFileSync("src/renderer/src/i18n/rendererCopy.zh-TW.ts", "utf8");

	assert.match(dialog, /data-testid="connected-workbench-mode-local"/);
	assert.match(dialog, /data-testid="connected-workbench-mode-remote"/);
	assert.match(dialog, /DirectoryBrowser/);
	assert.match(dialog, /createWorkbenchGenerationFence/);
	assert.match(dialog, /ensureConnected\(/);
	assert.match(dialog, /readWorkbenchHistory/);
	assert.match(dialog, /history\.unavailable/);
	assert.match(dialog, /history\.empty/);
	assert.doesNotMatch(dialog, /sessions\.send\b|sessions\.create\b|terminal\.create|runRuntime\(/);
	assert.doesNotMatch(sidebar, /connected-workbench-open/, "侧栏入口先隐藏，功能仍由弹框保留");
	assert.doesNotMatch(sidebar, /setConnectedWorkbenchOpen\(true\)/);
	assert.match(overlays, /<ConnectedWorkbenchDialog \/>/);
	for (const dictionary of [zhCn, enUs, zhTw]) {
		assert.match(dictionary, /"connectedWorkbench\.open":/);
		assert.match(dictionary, /"connectedWorkbench\.history\.unavailable":/);
		assert.match(dictionary, /"connectedWorkbench\.capability\.deleteData":/);
	}
});
