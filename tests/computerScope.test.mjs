import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 侧栏「当前电脑」只是视图过滤。SSH 主机是连接记录，不是另一台工作电脑。
 */

const { COMPUTER_SCOPE_LOCAL, computerScopeForRemote, remoteComputerIdFromScope, isRemoteComputerScope, projectsInComputerScope, projectIdsInComputerScope, emptyProjectsCopyKey } = loadTsCommonJs("src/renderer/src/components/sidebar/computerScope.ts");

function localProject(id) {
	return { id, name: id, path: `D:/work/${id}`, lastOpenedAt: 1 };
}

function remoteProject(id, hostId) {
	return { id, name: id, lastOpenedAt: 1, locator: { kind: "ssh", hostId, remotePath: `/home/${id}` } };
}

test("本机包含 SSH 项目，远程电脑不走本机项目树", () => {
	const local = localProject("local");
	const ssh = remoteProject("ssh", "host-a");
	const scope = computerScopeForRemote("computer-1");

	assert.equal(remoteComputerIdFromScope(COMPUTER_SCOPE_LOCAL), null);
	assert.equal(remoteComputerIdFromScope(scope), "computer-1");
	assert.equal(isRemoteComputerScope(scope), true);
	assert.deepEqual(
		projectsInComputerScope([local, ssh], COMPUTER_SCOPE_LOCAL).map((project) => project.id),
		["local", "ssh"],
	);
	assert.deepEqual(projectsInComputerScope([local, ssh], scope), []);
});

test("活动页只保留能找到、且属于当前范围的项目", () => {
	const byId = new Map([
		["local", localProject("local")],
		["mine", remoteProject("mine", "host-a")],
	]);
	assert.deepEqual(projectIdsInComputerScope(["local", "mine", "missing"], byId, COMPUTER_SCOPE_LOCAL), ["local", "mine"]);
	assert.deepEqual(projectIdsInComputerScope(["local", "mine", "missing"], byId, computerScopeForRemote("computer-1")), []);
});

test("空项目文案跟着范围走", () => {
	assert.equal(emptyProjectsCopyKey(COMPUTER_SCOPE_LOCAL), "sidebar.emptyProjectsDesc");
	assert.equal(emptyProjectsCopyKey(computerScopeForRemote("computer-1")), "sidebar.computer.emptyRemote");
});

test("连接页文案只描述连接记录，不把 SSH 主机说成另一台工作电脑", () => {
	const { zhCN } = loadTsCommonJs("src/renderer/src/i18n/rendererCopy.zh-CN.ts");
	assert.match(zhCN["settings.connections.intro"], /只保存连接记录/);
	assert.equal(zhCN["settings.connections.tabs.computers"], "远程电脑");
	assert.match(zhCN["settings.connections.computers.description"], /不能操作文件、Git 或终端/);
	assert.match(zhCN["settings.connections.ssh.description"], /连接记录/);
	assert.equal(zhCN["settings.connections.ssh.title"], "SSH 主机");
	assert.equal(zhCN["connectedWorkbench.title"], undefined);
});

test("0.15.0 发版暂时隐藏远程电脑入口，SSH 与手机配对保留", () => {
	const { REMOTE_COMPUTER_UI_ENABLED } = loadTsCommonJs("src/renderer/src/utils/remoteComputerFeature.ts");
	assert.equal(REMOTE_COMPUTER_UI_ENABLED, false);

	const connections = readFileSync("src/renderer/src/components/app/settings/ConnectionsTab.tsx", "utf8");
	assert.match(connections, /REMOTE_COMPUTER_UI_ENABLED && \(\s*<TabsTrigger variant="line" value="computers">/);
	assert.match(connections, /REMOTE_COMPUTER_UI_ENABLED && \(\s*<TabsContent value="computers"/);
	assert.match(connections, /<TabsTrigger variant="line" value="ssh">/);
	assert.match(connections, /<TabsContent value="phone"/);

	const sidebar = readFileSync("src/renderer/src/components/sidebar/ComputerScopeSlot.tsx", "utf8");
	assert.match(sidebar, /if \(!REMOTE_COMPUTER_UI_ENABLED\) return props\.mode === "switcher" \? null : props\.local;/);
});
