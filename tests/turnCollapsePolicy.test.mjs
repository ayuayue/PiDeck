import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";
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

const viewport = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
const disclosure = readFileSync("src/renderer/src/components/session/timeline/useTimelineDisclosure.ts", "utf8");
test("手动开合按会话和轮次隔离，删除会话时释放", () => {
	assert.match(viewport, /useTimelineDisclosure\(sessionId, branchKey\)/);
	assert.match(disclosure, /useAtom\(readScope\(branchKey\)\)/);
	assert.match(sessionAtoms, /set\(removeSessionTimelineReadingAtom, sessionId\)/);
});
test("submission animation defers the new-turn collapse until it settles", () => {
	const host = quickMessageHookHost();
	let tick = 0,
		manual = new Set(["row"]),
		writes = 0;
	const { useTimelineDisclosure } = loadTsCommonJs("src/renderer/src/components/session/timeline/useTimelineDisclosure.ts", {
		stubs: {
			react: host.react,
			"../../../atoms/session-timeline-atoms": { readScope: (id) => id, newTurnCollapseTickBySessionIdAtomFamily: (id) => id },
			jotai: {
				useAtomValue: () => tick,
				useAtom: () => [
					manual,
					(update) => {
						manual = update(manual);
						writes++;
					},
				],
			},
		},
	});
	const render = () => host.render(() => useTimelineDisclosure("a", "branch"));
	render().setSubmissionAnimating(true);
	tick++;
	render();
	tick++;
	render();
	assert.equal(writes, 0);
	assert.ok(manual.has("row"));
	render().setSubmissionAnimating(false);
	render();
	render();
	assert.equal(writes, 1);
	assert.equal(manual.size, 0);
	host.unmount();
	const flat = readFileSync("src/renderer/src/components/session/timeline/FlatTimelineViewport.tsx", "utf8");
	assert.match(viewport, /onSubmissionMotion=\{setSubmissionAnimating\}/);
	assert.match(flat, /submission !== null && submission.progress < 1/);
	assert.match(flat, /onSubmissionMotion\?\.\(submissionAnimating\)/);
	assert.match(flat, /interruptSubmissionMotion/);
	assert.match(flat, /setSubmission\(null\)/);
	assert.match(disclosure, /newTurnCollapseTickBySessionIdAtomFamily\(sessionId\)/);
});
