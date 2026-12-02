/**
 * 后端切换锁定规则（2026-10 用户反馈）：
 * 1. 首发投递中或会话已有真实内容时锁定，不能是「runtime 已绑定」——
 *    预热/认领出来的 pi 进程还没产生任何消息，按 runtime 锁会让
 *    「新建会话 → 切生图/生视频」永久锁死（连生视频模式都退不出来）；
 * 2. 未开始对话的会话换后端前必须停掉已绑定 runtime：主进程边界防御要求「无绑定 runtime」
 *    才接受 backend 变更，且没人用的预热进程必须回收（否则挂到会话被删）。
 * 源码正则契约（空白容忍），与 tests/acpBackendSwitch.test.mjs 同风格。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const controller = readFileSync("src/renderer/src/hooks/useSessionComposerController.ts", "utf8");

test("后端和目录共用锁定状态，操作入口读取实时状态以挡住已打开的菜单", () => {
	assert.match(controller, /const backendLocked = useAtomValue\(sessionComposerContextLockedAtomFamily\(sessionId\)\)/);
	const change = controller.slice(controller.indexOf("const changeBackend = useCallback"), controller.indexOf("const changeAcpTool"));
	assert.ok(change.includes("if (store.get(sessionComposerContextLockedAtomFamily(sessionId))) return;"));
	const resolved = change.indexOf("const resolved =");
	const guard = change.indexOf("if (store.get(sessionComposerContextLockedAtomFamily(sessionId))) return;", resolved);
	const update = change.indexOf("desktopApi.sessions.updateRecord(sessionId,");
	assert.ok(guard > resolved && update > guard, "异步解析默认值之后、写后端之前必须重新检查首发状态");
});

test("changeBackend 在改 record 前回收未使用的 runtime", () => {
	const start = controller.indexOf("const changeBackend = useCallback");
	const end = controller.indexOf("const changeAcpTool");
	assert.ok(start >= 0 && end > start, "必须能定位 changeBackend");
	const change = controller.slice(start, end);
	assert.match(change, /const boundAgentId = runtime\?\.agentId;/, "必须取当前绑定的 agentId");
	const stop = change.indexOf("await desktopApi.system.stopAgent(boundAgentId)");
	const update = change.indexOf("desktopApi.sessions.updateRecord(sessionId,");
	assert.ok(stop >= 0, "切换前必须停掉已绑定 runtime（回收预热进程）");
	assert.ok(update > stop, "必须先停进程再改 record：主进程要求无绑定 runtime 才接受 backend 变更");
	// 停不掉不拦：交给主进程守卫给出明确报错
	assert.match(change, /await desktopApi\.system\.stopAgent\(boundAgentId\);\s*\n\s*\} catch \{/, "stopAgent 必须自带兜底，失败不阻断切换链");
	assert.match(change, /\[backendLocked, isGuideBootstrapSession, isRemoteProjectSession, record, runtime\?\.agentId, sessionId, store, upsertSession\]/, "deps 必须带 runtime?.agentId 与远端固定 pi 守卫");
});
