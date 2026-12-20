import { sessionTimelineControllerSource } from "./helpers/sessionTimelineControllerSources.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { previewApiSource } from "./helpers/previewApiSources.mjs";
import { sessionAtomsSource } from "./helpers/sessionAtomsSources.mjs";

const turnExecution = readFileSync("src/renderer/src/components/session/turn/useTurnExecution.ts", "utf8");
// dispatchPromptSnapshot 已迁入 useSessionPromptDispatch（App 只保留接线）。
const app = readFileSync("src/renderer/src/hooks/session/useSessionPromptDispatch.ts", "utf8");
const appUiAtoms = readFileSync("src/renderer/src/atoms/app-ui-atoms.ts", "utf8");
const settingsStore = readFileSync("src/main/settings/SettingsStore.ts", "utf8");
const sessionAtoms = sessionAtomsSource;
const turnRow = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");

test("queued prompt drains bump the new-turn collapse tick", () => {
	// 排队投递（steer「插入当前回合」/ followUp 排队）从 dispatchPromptSnapshot 出口提交，
	// 必须与普通发送一样 bump tick；否则重启后（tick=0）第一次排队发送永远不会
	// 触发「新一轮折叠」，上一轮（尤其被打断、无最终回答的轮）一直保持展开。
	const dispatchStart = app.indexOf("const dispatchPromptSnapshot = useCallback(");
	assert.ok(dispatchStart > 0, "dispatchPromptSnapshot exists");
	const dispatch = app.slice(dispatchStart);
	const acceptedIndex = dispatch.indexOf("if (!result.accepted)");
	const bumpIndex = dispatch.indexOf("store.set(bumpNewTurnCollapseTickAtom, sessionId)");
	assert.ok(acceptedIndex > 0, "send fails fast on rejected prompt");
	assert.ok(bumpIndex > acceptedIndex, "tick bump happens only after accepted");
});

test("new-turn collapse is unconditional: the switch is gone from every layer", () => {
	// 开关已删除（用户要求恒定开启）：契约/默认值/UI/i18n 任何一层残留 key，
	// 都会让人以为还能关（或让旧 UI 读一个没人写的字段）。
	const layers = [
		["shared types", readFileSync("src/shared/types/settings.ts", "utf8")],
		["App 首屏默认值", app],
		["TurnFlowSettings", appUiAtoms],
		["useTurnExecution", turnExecution],
		["TurnRow", turnRow],
		["CommonTab", readFileSync("src/renderer/src/components/app/settings/CommonTab.tsx", "utf8")],
		["unsavedChangesSummary", readFileSync("src/renderer/src/components/app/settings/unsavedChangesSummary.ts", "utf8")],
		["settingsFieldAnchors", readFileSync("src/renderer/src/utils/settingsFieldAnchors.ts", "utf8")],
		["previewApi", previewApiSource],
		["i18n zh-CN", readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8")],
		["i18n en-US", readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8")],
	];
	for (const [label, source] of layers) {
		assert.doesNotMatch(source, /collapsePrevRunsOnNewTurn/, `${label} 不应再引用已删除的开关`);
	}
	// SettingsStore 只保留迁移用的字面量（清理旧字段），默认值不得再出现。
	assert.doesNotMatch(settingsStore, /collapsePrevRunsOnNewTurn:\s*true/);
	// 行为无条件：初始态与 effect 都不再读开关。
	assert.doesNotMatch(turnExecution, /if \(!opts\.collapsePrevRunsOnNewTurn\) return;/);
});

test("SettingsStore 启动时清理旧开关字段并落盘一次", () => {
	// 设置对象整体持久化：不删旧字段，下一次任意保存都会把它写回磁盘。
	assert.match(settingsStore, /this\.migrateRemovedCollapsePrevRunsSwitch\(\)/);
	assert.match(settingsStore, /private migrateRemovedCollapsePrevRunsSwitch\(\)/);
	assert.match(settingsStore, /const legacy = this\.settings as unknown as Record<string, unknown>;/);
	assert.match(settingsStore, /delete legacy\.collapsePrevRunsOnNewTurn;/);
	assert.match(settingsStore, /void this\.save\(\)\.catch\(\(\) => undefined\)/);
});

test("手动开合按会话和轮次隔离，删除会话时释放", () => {
	assert.match(sessionAtoms, /runStepsVisibleMemoryBySessionIdAtomFamily/);
	assert.match(turnRow, /runStepsVisibleMemoryBySessionIdAtomFamily/);
	assert.match(sessionAtoms, /runStepsVisibleMemoryBySessionIdAtomFamily[.]remove[(]sessionId[)]/);
});
// 「发送后动画先向上再向下」根因回归（2026-10）：折叠信号在置顶动画途中到达，
// 上一轮执行过程从新消息上方骤缩，动画中的视口补偿把 scrollTop 往回带。
test("send-pin animation defers the new-turn collapse until it settles", () => {
	const controller = sessionTimelineControllerSource;
	const sendScroll = readFileSync("src/renderer/src/hooks/timeline/sendScroll.ts", "utf8");
	// 延后开合的行为由 turnExecutionCollapseDefer 实测。
	// 会话级标记 atom + 删除会话时清理（family 无自动 GC）
	assert.match(sessionAtoms, /export const sendPinAnimatingByIdAtom = atom<Record<string, boolean>>\(\{\}\)/);
	assert.match(sessionAtoms, /sendPinAnimatingBySessionIdAtomFamily/);
	assert.match(sessionAtoms, /sendPinAnimatingBySessionIdAtomFamily\.remove\(sessionId\)/);
	assert.match(sessionAtoms, /set\(sendPinAnimatingByIdAtom, \(prevMap\) =>/);
	// TurnRow 订阅并透传给 useTurnExecution
	assert.match(turnRow, /sendPinAnimatingBySessionIdAtomFamily\(props\.sessionId\)/);
	assert.match(turnRow, /\bsendPinAnimating,/);
	// controller 在动画生命周期内维护标记：开始置 true、完成/取消置 false，
	// 且 pin 立即结束（短会话/无行/距离 0）时同步兜底，避免标记悬挂让折叠永不执行。
	assert.match(controller, /setSendPinAnimating\(true\)/);
	assert.match(controller, /onCancel: \(\) => setSendPinAnimating\(false\)/);
	assert.match(controller, /if \(!sendScrollRef\.current\.isAnimating\) setSendPinAnimating\(false\)/);
	// 动画被用户滚动/切会话打断时 positioner 必须通知（否则 onComplete 永不触发）
	assert.match(sendScroll, /onCancel\?: \(\) => void;/);
	assert.match(sendScroll, /if \(wasAnimating\) this\.callbacks\?\.onCancel\?\.\(\);/);
});
