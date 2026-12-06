import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 「工具勾了 bypass 权限，但 agent 的模式枚举里没有全放行档」时的行为（原 #556）。
 *
 * #556 当年的处理是「空操作 + 一条『配置不生效』提示」；W2 之后放行改由客户端在
 * `session/request_permission` 就地应答兑现（见 docs/acp-permission-levels-plan.md §6、
 * tests/acpAgentManager.test.mjs 的自动放行用例），所以配置层不该再下发、也不该再报
 * 「不生效」——提示改在真正自动放行时发（notice.acpPermissionsAutoApproved）。
 */
const { AcpConfigOptions } = loadTsCommonJs("src/main/acp/AcpConfigOptions.ts");

const AGY_MODES = [
	{ value: "default", name: "Default" },
	{ value: "accept-edits", name: "Accept edits" },
	{ value: "plan", name: "Plan" },
];

function createOptions(configOptions, tool = { id: "agy", name: "agy", command: "agy", args: ["acp"], bypassPermissions: true }) {
	const requests = [];
	const changed = [];
	const runtime = {
		tool,
		tab: { id: "agent-1" },
		configOptions,
		conn: { isClosed: () => false, request: (method, params) => (requests.push({ method, params }), Promise.resolve({ configOptions })) },
	};
	const options = new AcpConfigOptions({
		requireRuntime: () => runtime,
		ownsRuntime: () => true,
		onConfigOptionsChanged: (tab, next) => changed.push({ tab, next }),
	});
	return { options, runtime, requests, changed };
}

test("没有全放行档：配置层不下发、不抛错，并把「未到位」如实记到 runtime（审批桥接照此兜底）", async () => {
	const { options, runtime, requests } = createOptions([{ id: "mode", name: "Mode", type: "select", currentValue: "default", options: AGY_MODES }]);
	await options.applyToolPermissionDefault(runtime);
	assert.deepEqual(requests, [], "重复下发一个不存在的档位只会换来 agent 的拒绝");
	assert.equal(runtime.permissionLevelReached, false, "枚举里没有这一档 = 未到位，审批兜底必须接住");
});

test("有全放行档且已在档上：不重复下发，且算「已到位」", async () => {
	const { options, runtime, requests } = createOptions([{ id: "mode", name: "Mode", type: "select", currentValue: "yolo", options: [{ value: "auto" }, { value: "yolo" }] }]);
	await options.applyToolPermissionDefault(runtime);
	assert.deepEqual(requests, []);
	assert.equal(runtime.permissionLevelReached, true);
});

test("有全放行档但不在档上：照常下发（既有能力没被削弱）", async () => {
	const { options, runtime, requests } = createOptions(
		[
			{ id: "mode", name: "Mode", type: "select", currentValue: "agent", options: [{ value: "read-only" }, { value: "workspace-write" }, { value: "agent" }, { value: "agent-full-access" }] },
			{ id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low" }, { value: "high" }] },
		],
		{ id: "codex", name: "Codex CLI", command: "npx", args: ["-y", "@agentclientprotocol/codex-acp"], bypassPermissions: true },
	);
	await options.applyToolPermissionDefault(runtime);
	assert.equal(requests.length, 1);
	assert.equal(requests[0].params.configId, "mode");
	assert.equal(requests[0].params.value, "agent-full-access");
	assert.equal(runtime.permissionLevelReached, true, "agent 接受了下载 = 已到位，不应再由客户端代答");
});

test("没勾 bypass：一律不下发（默认权限不动）", async () => {
	const { options, runtime, requests } = createOptions([{ id: "mode", name: "Mode", type: "select", currentValue: "default", options: AGY_MODES }], {
		id: "agy",
		name: "agy",
		command: "agy",
		args: ["acp"],
		bypassPermissions: false,
	});
	await options.applyToolPermissionDefault(runtime);
	assert.deepEqual(requests, []);
	assert.equal(runtime.permissionLevelReached, undefined, "没配档位 = 跟随 agent，不参与兜底判定");
});

test("没有模式枚举：不下发，按未到位处理", async () => {
	const { options, runtime, requests } = createOptions(undefined);
	await options.applyToolPermissionDefault(runtime);
	assert.deepEqual(requests, []);
	assert.equal(runtime.permissionLevelReached, false);
});
