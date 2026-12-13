/**
 * 后端切换锁定规则（2026-10 用户反馈）：
 * 1. 首发投递中或会话已有真实内容时锁定，不能是「runtime 已绑定」——
 *    预热/认领出来的 pi 进程还没产生任何消息，按 runtime 锁会让
 *    「新建会话 → 切生图/生视频」永久锁死（连生视频模式都退不出来）；
 * 2. 主进程在同一事务中取消旧 runtime 并更新记录；渲染层拆成两次 IPC 会让旧工具在中间被重新预热。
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

test("changeBackend 交由主进程统一回收 runtime 并更新记录", () => {
	const change = controller.slice(controller.indexOf("const changeBackend = useCallback"), controller.indexOf("const changeAcpTool"));
	assert.match(change, /if \(isRemoteProjectSession\) return;/);
	assert.doesNotMatch(change, /\bstopAgent\s*\(/, "禁止在更新事务前单独停进程");
	assert.match(change, /await desktopApi\.sessions\.updateRecord\(sessionId, \{\s*backend: next,/);
});
