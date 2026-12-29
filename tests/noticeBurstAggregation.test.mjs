import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { settingsModalSource } from "./helpers/settingsModalSources.mjs";

/**
 * 批量/连发场景的 toast 聚合回归：
 * 一次操作涉及多条内容时（扩展冲突、终端批量关闭、时间线失败诊断、
 * 图片批量添加、配置批量保存）只弹一条汇总提示，不按条连弹；
 * 后台 Ask 是各自独立的待办事项，必须保留每条独立 toast 与跳转动作。
 */

test("扩展冲突多条合并成一条警告 toast", () => {
	const i18n = loadTsCommonJs("src/renderer/src/i18n.ts");
	i18n.setI18nLocale("zh-CN");
	const message = i18n.t("config.extensionConflictMany", { count: 3, builtIn: "内置A", thirdParty: "第三方B" });
	assert.match(message, /3/);
	assert.match(message, /内置A/);
	assert.match(message, /第三方B/);
	const source = readFileSync("src/renderer/src/config/ExtensionsTab.tsx", "utf8");
	const effect = source.slice(source.indexOf("useEffect(() => {"), source.indexOf("const handleRemoveBuiltIn"));
	assert.doesNotMatch(effect, /for \(const c of/, "冲突通知不能再逐条循环弹 toast");
	assert.match(effect, /conflicts\.length === 1 \? t\("config\.extensionConflict", params\) : t\("config\.extensionConflictMany", \{ \.\.\.params, count: conflicts\.length \}\)/);
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
	assert.match(zh, /"config\.extensionConflictMany":/);
	assert.match(en, /"config\.extensionConflictMany":/);
});

test("终端批量关闭失败汇总成一条 toast", async () => {
	const harness = await import("./helpers/terminalDockHarness.mjs");
	const h = harness.dockHarness();
	await h.ready();
	h.setClose(async (id) => {
		if (id === "A") throw new Error("A close failed");
		if (id === "B") throw new Error("B close failed");
	});
	h.closeAll();
	await h.settle();
	const errorNotices = h.notices.filter(([, , tone]) => tone === "error");
	assert.equal(errorNotices.length, 1, "两个标签关闭失败只应弹一条错误 toast");
	assert.match(errorNotices[0][0], /terminal\.closeManyFailed/);
	h.unmount();
});

test("后台 Ask 每条保留独立常驻 toast 与自己的跳转动作（不合并）", () => {
	const runtime = loadTsCommonJs("src/renderer/src/utils/runtimeNotification.ts");
	const uiById = {
		"s-a": { runtimeGeneration: 1, requests: { r1: { status: "pending", request: { method: "confirm", requestId: "r1" } } } },
		"s-b": { runtimeGeneration: 1, requests: { r2: { status: "pending", request: { method: "input", requestId: "r2" } } } },
	};
	const asks = runtime.collectPendingBackgroundAsks(uiById);
	const keys = [];
	for (const ask of asks) keys.push(ask.key);
	assert.deepEqual(keys, ["s-a:1:r1", "s-b:1:r2"], "多个后台 Ask 各自保留独立条目");
	assert.equal(typeof runtime.summarizePendingBackgroundAsks, "undefined", "不得存在汇总函数");
	const patrol = readFileSync("src/renderer/src/hooks/useBackgroundAskPatrol.ts", "utf8");
	assert.match(patrol, /for \(const ask of collectPendingBackgroundAsks\(sessionRuntimeUiById\)\)/, "每个待回答 Ask 仍独立处理");
	assert.match(patrol, /label: t\("ask\.jumpToSession"\), onClick: \(\) => onFocusSession\(ask\.sessionId\)/);
	assert.match(patrol, /backgroundAskNoticeIdMap\.set\(ask\.key, noticeId\)/);
	assert.doesNotMatch(patrol, /summarizePendingBackgroundAsks/, "不能把多个 Ask 合并成一条，否则无法分别跳转");
	const runtimeNotification = readFileSync("src/renderer/src/utils/runtimeNotification.ts", "utf8");
	assert.doesNotMatch(runtimeNotification, /summarizePendingBackgroundAsks/);
});

test("时间线诊断 toast 不合并：每条新诊断保留自己的标题/正文/稳定 id", () => {
	const i18n = loadTsCommonJs("src/renderer/src/i18n.ts");
	i18n.setI18nLocale("zh-CN");
	const { composeFailureNotice } = loadTsCommonJs("src/renderer/src/components/session/timelineFailureNotice.ts", { stubs: { "../../i18n": i18n } });
	const retry = composeFailureNotice({ id: "m1", agentId: "a1", role: "system", text: "retry", timestamp: 1, meta: { i18nKey: "diagnostic.retryFailed" } });
	const failed = composeFailureNotice({ id: "m2", agentId: "a1", role: "error", text: "boom", timestamp: 2, meta: { i18nKey: "diagnostic.requestFailed" } });
	assert.notEqual(retry.title, failed.title);
	assert.equal(retry.kind, "info");
	assert.equal(failed.kind, "error");
	assert.equal(retry.id, "session-retry:a1");
	assert.equal(failed.id, undefined);
	const timeline = readFileSync("src/renderer/src/components/session/SessionMessageTimeline.tsx", "utf8");
	const notice = readFileSync("src/renderer/src/components/session/timelineFailureNotice.ts", "utf8");
	assert.match(timeline, /for \(const message of result\.toasts\) showFailureToast\(message\)/);
	assert.doesNotMatch(timeline, /showFailureToasts|composeFailureSummaryNotice/);
	assert.doesNotMatch(notice, /composeFailureSummaryNotice/);
});

test("图片批量添加失败按同类合并计数，不逐张弹 toast", () => {
	const composerImages = loadTsCommonJs("src/renderer/src/utils/composerImages.ts");
	assert.equal(composerImages.base64DataBytes("AAAA"), 3);
	assert.ok(composerImages.COMPOSER_ATTACHMENT_BUDGET_BYTES > 0);
	const draftAssist = readFileSync("src/renderer/src/hooks/session/composer/useComposerDraftAssist.ts", "utf8");
	const addImage = draftAssist.slice(draftAssist.indexOf("const addImageFiles = useCallback"), draftAssist.indexOf("const resolveLiveInsertCaret"));
	assert.doesNotMatch(addImage, /showNotice\([^)]*\);\s*continue;/, "预算超限不能在循环里逐张弹");
	assert.match(addImage, /budgetRejected \+= 1/);
	assert.match(addImage, /app\.imageBatchRejected/);
	const paste = readFileSync("src/renderer/src/hooks/session/composer/useComposerPaste.ts", "utf8");
	const addReference = paste.slice(paste.indexOf("const addReferenceImagePaths = useCallback"), paste.indexOf("const onDrop = useCallback"));
	assert.doesNotMatch(addReference, /catch \(error\) \{\s*showNotice/, "参考图读取失败不能在循环里逐张弹");
	assert.match(addReference, /tooLarge \+= 1/);
	assert.match(addReference, /app\.imageBatchRejected/);
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
	assert.match(zh, /"app\.imageBatchRejected":/);
	assert.match(en, /"app\.imageBatchRejected":/);
});

test("配置批量保存静默子页成功 toast，只弹一条汇总", async () => {
	const { isConfigSaveToastSuppressed, withConfigSaveToastsSuppressed } = loadTsCommonJs("src/renderer/src/config/configSaveToastGate.ts");
	assert.equal(isConfigSaveToastSuppressed(), false);
	await withConfigSaveToastsSuppressed(async () => {
		assert.equal(isConfigSaveToastSuppressed(), true);
	});
	assert.equal(isConfigSaveToastSuppressed(), false, "异常/结束后抑制门必须归零");
	await assert.rejects(() =>
		withConfigSaveToastsSuppressed(async () => {
			throw new Error("boom");
		}),
	);
	assert.equal(isConfigSaveToastSuppressed(), false);

	const orchestration = readFileSync("src/renderer/src/config/configModal/useConfigSaveOrchestration.ts", "utf8");
	assert.match(orchestration, /withConfigSaveToastsSuppressed/);
	assert.match(orchestration, /t\("config\.savedMany", \{ count: saved \}\)/);
	assert.match(orchestration, /if \(keys\.length === 1\) return saveByKey\(keys\[0\]\)/, "单一脏来源保留该页原本的具体提示，不静默也不换成泛化汇总");
	const modal = readFileSync("src/renderer/src/ConfigModal.tsx", "utf8");
	assert.match(modal, /createGuardedShowToast\(showNotice\)/);
	const settingsModal = settingsModalSource;
	assert.match(settingsModal, /const coalesceToasts = settingsSources \+ independentSources > 1;/);
	assert.match(settingsModal, /coalesceToasts \? await withConfigSaveToastsSuppressed\(saveIndependent\) : await saveIndependent\(\)/);
	for (const file of ["src/renderer/src/components/app/settings/visionDraft.ts", "src/renderer/src/components/config/ImageGenSection.tsx", "src/renderer/src/components/config/VideoGenSection.tsx"]) {
		assert.match(readFileSync(file, "utf8"), /if \(!isConfigSaveToastSuppressed\(\)\) showNotice\(/, `${file} 在批量保存时静默具体成功提示，单一来源时照常弹`);
	}
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
	assert.match(zh, /"config\.savedMany":/);
	assert.match(en, /"config\.savedMany":/);
});
