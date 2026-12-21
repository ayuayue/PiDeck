import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 侧栏「当前电脑」只是视图过滤。SSH 主机是连接记录，不是另一台工作电脑。
 */

const { COMPUTER_SCOPE_LOCAL, computerScopeForHost, hostIdFromComputerScope, projectMatchesComputerScope, projectsInComputerScope, projectIdsInComputerScope, emptyProjectsCopyKey } = loadTsCommonJs("src/renderer/src/components/sidebar/computerScope.ts");

function localProject(id) {
	return { id, name: id, path: `D:/work/${id}`, lastOpenedAt: 1 };
}

function remoteProject(id, hostId) {
	return { id, name: id, lastOpenedAt: 1, locator: { kind: "ssh", hostId, remotePath: `/home/${id}` } };
}

test("本机排除远端，主机只匹配自己的 locator.hostId", () => {
	const local = localProject("local");
	const chat = { ...localProject("builtin-chat"), kind: "chat" };
	const wsl = { ...localProject("wsl"), environment: "wsl", wslDistro: "Ubuntu" };
	const mine = remoteProject("mine", "host-a");
	const other = remoteProject("other", "host-b");
	const scope = computerScopeForHost("host-a");

	assert.equal(COMPUTER_SCOPE_LOCAL, "local");
	assert.equal(hostIdFromComputerScope(COMPUTER_SCOPE_LOCAL), null);
	assert.equal(hostIdFromComputerScope(scope), "host-a");
	assert.deepEqual(
		projectsInComputerScope([local, chat, wsl, mine, other], COMPUTER_SCOPE_LOCAL).map((project) => project.id),
		["local", "builtin-chat", "wsl"],
	);
	assert.deepEqual(
		projectsInComputerScope([local, mine, other], scope).map((project) => project.id),
		["mine"],
	);
	assert.equal(projectMatchesComputerScope(mine, scope), true);
	assert.equal(projectMatchesComputerScope(other, scope), false);
});

test("活动页只保留能找到、且属于当前范围的项目", () => {
	const byId = new Map([
		["local", localProject("local")],
		["mine", remoteProject("mine", "host-a")],
	]);
	assert.deepEqual(projectIdsInComputerScope(["local", "mine", "missing"], byId, COMPUTER_SCOPE_LOCAL), ["local"]);
	assert.deepEqual(projectIdsInComputerScope(["local", "mine", "missing"], byId, computerScopeForHost("host-a")), ["mine"]);
});

test("空项目文案跟着范围走", () => {
	assert.equal(emptyProjectsCopyKey(COMPUTER_SCOPE_LOCAL), "sidebar.emptyProjectsDesc");
	assert.equal(emptyProjectsCopyKey(computerScopeForHost("host-a")), "sidebar.computer.emptyRemote");
});

test("连接页文案只描述连接记录，不把 SSH 主机说成另一台工作电脑", () => {
	const { zhCN } = loadTsCommonJs("src/renderer/src/i18n/rendererCopy.zh-CN.ts");
	assert.match(zhCN["settings.connections.intro"], /只保存连接记录/);
	assert.match(zhCN["settings.connections.intro"], /不切换工作电脑/);
	assert.match(zhCN["settings.connections.ssh.description"], /连接记录/);
	assert.equal(zhCN["settings.connections.ssh.title"], "SSH 主机");
	assert.equal(zhCN["connectedWorkbench.title"], undefined);
});
