/**
 * 标准 modes（`session/new|load` 的 `modes` + `session/set_mode`）单测。
 *
 * 覆盖四件事：握手回传的 modes 宽容解析、下发通道选择（configOptions 优先、modes 兜底）、
 * 现档位事件的落库/镜像规则（两条状态不得互相打架）、set_mode 被拒时只记日志。
 * 端到端版（真 manager + 内存假 CLI）见 tests/acpAgentManager.test.mjs 的 set_mode 用例。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { readAcpSessionModes } = loadTsCommonJs("src/main/acp/acpProtocol.ts");
const { acpSessionModesAsOption, resolveAcpModeChannel } = loadTsCommonJs("src/main/acp/acpToolConfig.ts");
const { AcpConfigOptions } = loadTsCommonJs("src/main/acp/AcpConfigOptions.ts");

/** Gemini CLI 的真实档位（packages/cli/src/acp/acpUtils.ts:buildAvailableModes）。 */
const GEMINI_MODES = {
	currentModeId: "default",
	availableModes: [
		{ id: "default", name: "Default" },
		{ id: "auto_edit", name: "Auto edit" },
		{ id: "yolo", name: "YOLO" },
	],
};
const MODE_OPTION = {
	id: "mode",
	name: "Mode",
	category: "mode",
	type: "select",
	currentValue: "default",
	options: [
		{ value: "default", name: "Default" },
		{ value: "yolo", name: "YOLO" },
	],
};

function fakeRuntime({ modes, configOptions, request } = {}) {
	const calls = [];
	const runtime = {
		tab: { id: "acp-1", deckSessionId: "deck-1", backend: "acp", cwd: "D:/proj-p1", status: "idle", title: "t", projectId: "p1", createdAt: 0 },
		acpSessionId: "sess-1",
		tool: { id: "gemini", name: "Gemini CLI", command: "gemini", args: ["--experimental-acp"], enabled: true, bypassPermissions: true },
		conn: {
			isClosed: () => false,
			request: async (method, params) => {
				calls.push({ method, params });
				return request ? request(method, params) : {};
			},
		},
		configOptions,
		sessionModes: modes,
	};
	return { runtime, calls };
}

function makeConfigOptions(runtime) {
	const logs = [];
	const pushed = [];
	const options = new AcpConfigOptions({
		requireRuntime: () => runtime,
		ownsRuntime: () => true,
		onConfigOptionsChanged: (_tab, list) => pushed.push(list),
		logger: { info: () => {}, warn: (_channel, message) => logs.push(message) },
	});
	return { options, logs, pushed };
}

test("readAcpSessionModes: 规范形态原样读出，裸数组老形态也容忍", () => {
	const state = readAcpSessionModes({ modes: GEMINI_MODES });
	assert.equal(state.currentModeId, "default");
	assert.equal(JSON.stringify(state.availableModes.map((mode) => mode.id)), JSON.stringify(["default", "auto_edit", "yolo"]));
	// 少数实现直接给数组：同级 currentModeId 补进来
	const bare = readAcpSessionModes({ modes: [{ id: "default" }, { id: "yolo" }], currentModeId: "yolo" });
	assert.equal(bare.currentModeId, "yolo");
	assert.equal(bare.availableModes.length, 2);
});

test("readAcpSessionModes: 空枚举/脏帧/modes 为空都当作「没有 modes」", () => {
	assert.equal(readAcpSessionModes(undefined), undefined);
	assert.equal(readAcpSessionModes({}), undefined);
	assert.equal(readAcpSessionModes({ modes: null }), undefined);
	assert.equal(readAcpSessionModes({ modes: { availableModes: [] } }), undefined);
	// 没有可用 id 的项丢弃；全丢完等于没有
	assert.equal(readAcpSessionModes({ modes: { availableModes: [{ id: "" }, { name: "no id" }, 42] } }), undefined);
	const filtered = readAcpSessionModes({ modes: { availableModes: [{ id: "default" }, { id: "" }, null] } });
	assert.equal(filtered.availableModes.length, 1);
});

test("resolveAcpModeChannel: configOptions 的 mode 项优先，只有标准 modes 时回落 set_mode", () => {
	const both = resolveAcpModeChannel([MODE_OPTION], GEMINI_MODES);
	assert.equal(both.transport, "config_option", "两种都给的 agent（Kimi/MiMo）保持既有行为，不双发");
	assert.equal(both.option.currentValue, "default");

	const modesOnly = resolveAcpModeChannel(undefined, GEMINI_MODES);
	assert.equal(modesOnly.transport, "set_mode");
	assert.equal(modesOnly.option.id, "mode", "投影出的选项 id 与 agent 自己的 mode 项同名");
	assert.equal(JSON.stringify(modesOnly.option.options.map((item) => item.value)), JSON.stringify(["default", "auto_edit", "yolo"]));

	assert.equal(resolveAcpModeChannel(undefined, undefined), undefined, "两条通道都没有 = 不可改档");
	assert.equal(resolveAcpModeChannel([], { availableModes: [] }), undefined);
});

test("acpSessionModesAsOption: 无 currentModeId 时不捏现值（否则「已是 bypass」会误命中）", () => {
	const option = acpSessionModesAsOption({ availableModes: [{ id: "yolo" }] });
	assert.equal(option.currentValue, undefined);
	assert.equal(option.options[0].name, "yolo", "缺 name 用 id 兜底");
});

test("applyConfigOption: modes-only 会话改 mode 走 session/set_mode（参数只带 sessionId + modeId）", async () => {
	const { runtime, calls } = fakeRuntime({ modes: GEMINI_MODES });
	const { options } = makeConfigOptions(runtime);
	const returned = await options.applyConfigOption("acp-1", "mode", "yolo");
	assert.equal(calls.length, 1);
	assert.equal(calls[0].method, "session/set_mode");
	assert.equal(JSON.stringify(calls[0].params), JSON.stringify({ sessionId: "sess-1", modeId: "yolo" }));
	assert.equal(returned.length, 0, "modes-only 会话没有 configOptions 可回传");
	assert.equal(runtime.sessionModes.currentModeId, "yolo", "下发成功即更新现档位");
});

test("applyConfigOption: 两种通道都给时仍发 set_config_option", async () => {
	const { runtime, calls } = fakeRuntime({ modes: GEMINI_MODES, configOptions: [MODE_OPTION], request: () => ({ configOptions: [{ ...MODE_OPTION, currentValue: "yolo" }] }) });
	const { options } = makeConfigOptions(runtime);
	const returned = await options.applyConfigOption("acp-1", "mode", "yolo");
	assert.equal(JSON.stringify(calls.map((call) => call.method)), JSON.stringify(["session/set_config_option"]));
	assert.equal(returned[0].currentValue, "yolo");
	// 非 mode 的配置项同样不受影响
	await options.applyConfigOption("acp-1", "model", "o3");
	assert.equal(calls.length, 2);
	assert.equal(calls[1].method, "session/set_config_option");
});

test("applyConfigOption: set_mode 响应带 currentModeId 时以响应为准（后到者覆盖）", async () => {
	const { runtime, calls } = fakeRuntime({ modes: GEMINI_MODES, request: () => ({ currentModeId: "auto_edit" }) });
	const { options } = makeConfigOptions(runtime);
	await options.applyConfigOption("acp-1", "mode", "yolo");
	assert.equal(calls[0].method, "session/set_mode");
	assert.equal(runtime.sessionModes.currentModeId, "auto_edit");
});

test("applyCurrentMode: 事件更新现档位；同理镜像进 mode configOption，未知值只落 runtime", () => {
	const { runtime } = fakeRuntime({ modes: GEMINI_MODES, configOptions: [MODE_OPTION] });
	const { options, pushed } = makeConfigOptions(runtime);

	options.applyCurrentMode(runtime, "yolo");
	assert.equal(runtime.sessionModes.currentModeId, "yolo");
	assert.equal(runtime.configOptions[0].currentValue, "yolo", "configOption 是 UI 唯一数据源，必须镜像");
	assert.equal(pushed.length, 1, "镜像后要推整表，渲染层才会刷新");

	// 枚举里没有的值：只记 runtime 档位，不写进 currentValue（否则 select 显示选不中的值）
	options.applyCurrentMode(runtime, "not-a-real-mode");
	assert.equal(runtime.sessionModes.currentModeId, "not-a-real-mode");
	assert.equal(runtime.configOptions[0].currentValue, "yolo");
	assert.equal(pushed.length, 1);

	// 空值/非字符串忽略
	options.applyCurrentMode(runtime, "");
	options.applyCurrentMode(runtime, undefined);
	assert.equal(runtime.sessionModes.currentModeId, "not-a-real-mode");
});

test("applyCurrentMode: modes-only 会话只更新 runtime 档位，不伪造 configOptions", () => {
	const { runtime } = fakeRuntime({ modes: GEMINI_MODES });
	const { options, pushed } = makeConfigOptions(runtime);
	const available = [...runtime.sessionModes.availableModes];
	options.applyCurrentMode(runtime, "yolo");
	assert.equal(runtime.sessionModes.currentModeId, "yolo");
	assert.equal(runtime.configOptions, undefined);
	assert.equal(pushed.length, 0);
	assert.equal(JSON.stringify(runtime.sessionModes.availableModes), JSON.stringify(available), "枚举不因事件而变");
});

test("applyToolPermissionDefault: modes-only 时下发 yolo；被拒只记日志，不抛给调用方", async () => {
	const ok = fakeRuntime({ modes: GEMINI_MODES });
	const okOptions = makeConfigOptions(ok.runtime).options;
	await okOptions.applyToolPermissionDefault(ok.runtime);
	assert.equal(JSON.stringify(ok.calls.map((call) => call.method)), JSON.stringify(["session/set_mode"]));
	assert.equal(ok.calls[0].params.modeId, "yolo");

	const rejected = fakeRuntime({
		modes: GEMINI_MODES,
		request: () => {
			throw new Error("ACP RPC error -32602: Invalid mode");
		},
	});
	const { options, logs } = makeConfigOptions(rejected.runtime);
	await options.applyToolPermissionDefault(rejected.runtime);
	assert.equal(logs.filter((message) => message.includes("permission level rejected") && message.includes("bypass")).length, 1, "拒绝必须留日志（含档位名）");
	assert.equal(rejected.runtime.sessionModes.currentModeId, "default", "被拒不得谎报已成档");
});

test("applyConfigOption: set_mode 被拒时向调用方抛错（显式改档不能静默失败）", async () => {
	const { runtime } = fakeRuntime({
		modes: GEMINI_MODES,
		request: () => {
			throw new Error("ACP RPC error -32602: Invalid mode");
		},
	});
	const { options } = makeConfigOptions(runtime);
	await assert.rejects(() => options.applyConfigOption("acp-1", "mode", "yolo"), /Invalid mode/);
	assert.equal(runtime.sessionModes.currentModeId, "default");
});

test("applyToolPermissionDefault: 没有 bypass 档 / 已在目标档 / 工具没开时都不发请求", async () => {
	const agy = fakeRuntime({ modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "accept-edits" }, { id: "plan" }] } });
	agy.runtime.tool = { ...agy.runtime.tool, id: "agy", name: "Google Antigravity", command: "agy", args: ["acp"] };
	await makeConfigOptions(agy.runtime).options.applyToolPermissionDefault(agy.runtime);
	assert.equal(agy.calls.length, 0, "枚举里没有全放行档 → 交给审批兜底，不空转");

	const already = fakeRuntime({ modes: { currentModeId: "yolo", availableModes: [{ id: "default" }, { id: "yolo" }] } });
	await makeConfigOptions(already.runtime).options.applyToolPermissionDefault(already.runtime);
	assert.equal(already.calls.length, 0, "已处于目标档不重复下发");

	const off = fakeRuntime({ modes: GEMINI_MODES });
	off.runtime.tool = { ...off.runtime.tool, bypassPermissions: false };
	await makeConfigOptions(off.runtime).options.applyToolPermissionDefault(off.runtime);
	assert.equal(off.calls.length, 0, "工具没开 bypass 权限不得动档位");
});

test("applyCurrentMode: 既无标准 modes 也无 mode configOption 时不凭空造状态", () => {
	const { runtime } = fakeRuntime({ configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "gpt-5" }] });
	const { options, pushed } = makeConfigOptions(runtime);
	options.applyCurrentMode(runtime, "yolo");
	assert.equal(runtime.sessionModes, undefined, "两条通道都没有的会话不该被这条事件唤醒");
	assert.equal(pushed.length, 0);
});

test("applyCurrentMode: catalog 重载中只落状态，不往渲染层推半截表", () => {
	const { runtime } = fakeRuntime({ modes: GEMINI_MODES, configOptions: [MODE_OPTION] });
	const { options, pushed } = makeConfigOptions(runtime);
	runtime.reloading = true;
	options.applyCurrentMode(runtime, "yolo");
	assert.equal(runtime.configOptions[0].currentValue, "yolo", "状态照旧更新（重载后回读的就是它）");
	assert.equal(pushed.length, 0, "与 config_option_update 同口径：重载期不推");
});
