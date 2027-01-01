import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { createStore } from "jotai/vanilla";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { dshSendBlockReason } = loadTsCommonJs("src/shared/types/dshRuntime.ts");
// 斜杠命令分类是纯函数：注入真实实现（而不是替身），避免测试里的判定与生产漂移。
const { classifyComposerSlashCommand } = loadTsCommonJs("src/renderer/src/utils/composerSlashCommand.ts");
const composerBehavior = loadTsCommonJs("src/renderer/src/composerBehavior.ts");
const quoteChip = loadTsCommonJs("src/renderer/src/components/session/composer/quoteChip.ts");
const browserAnnotationAtoms = loadTsCommonJs("src/renderer/src/atoms/browser-annotation-atoms.ts");
const browserAnnotationDraft = loadTsCommonJs("src/renderer/src/utils/browserAnnotationDraft.ts");
const browserAnnotation = loadTsCommonJs("src/shared/browserAnnotation.ts");
const { expandSessionReferences } = loadTsCommonJs("src/renderer/src/sending/outgoingExpansion.ts");

function compile(filePath, stubs = {}) {
	const source = readFileSync(filePath, "utf8");
	const output = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			esModuleInterop: true,
			jsx: ts.JsxEmit.ReactJSX,
		},
		fileName: filePath,
	}).outputText;
	const module = { exports: {} };
	const localRequire = (specifier) => stubs[specifier] ?? {};
	vm.runInNewContext(
		output,
		{
			module,
			exports: module.exports,
			require: localRequire,
			console,
			crypto: { randomUUID: () => "request-id" },
			Set,
		},
		{ filename: filePath },
	);
	return module.exports;
}

const sendSource = () => readFileSync("src/renderer/src/hooks/useSessionSend.ts", "utf8");
// 纯发送守卫已拆到独立模块（useSessionSend 只再导出）：手写沙箱不解析本地 import，
// 未桩的相对依赖会退化成 {}，因此这里直接加载真实实现并显式注入。
const sendGuards = loadTsCommonJs("src/renderer/src/hooks/session/composerSendGuards.ts");
const areaSource = () => readFileSync("src/renderer/src/components/session/ComposerArea.tsx", "utf8");
const runtimeSource = () => readFileSync("src/renderer/src/components/session/ComposerRuntimeIntegrations.tsx", "utf8");

function loadSendHelpers() {
	return compile("src/renderer/src/hooks/useSessionSend.ts", { "./session/composerSendGuards": sendGuards });
}

function loadImageHelpers() {
	return compile("src/renderer/src/utils/composerImages.ts");
}

function loadControllerHelpers() {
	return compile("src/renderer/src/hooks/useSessionComposerController.ts", {
		react: {},
		jotai: {},
	});
}

function createDeferred() {
	let resolve;
	let reject;
	const promise = new Promise((resolvePromise, rejectPromise) => {
		resolve = resolvePromise;
		reject = rejectPromise;
	});
	return { promise, resolve, reject };
}

function createSendHarness(initial = {}) {
	const atoms = {
		...browserAnnotationAtoms,
		currentSessionIdAtom: {},
		sessionDraftByIdAtom: {},
		sessionAttachmentsByIdAtom: {},
		sessionQuotesByIdAtom: {},
		sessionComposerModeByIdAtom: {},
		sessionRuntimeByIdAtom: {},
		sessionSendStateByIdAtom: {},
		sessionRecordsAtom: {},
		sideChatPendingContextByIdAtom: {},
		setSessionDraftAtom: {},
		setSessionAttachmentsAtom: {},
		setSessionQuotesAtom: {},
		setSessionSendStateAtom: {},
		bindSessionRuntimeAtom: {},
		upsertSessionAtom: {},
		// `/reload` 期间禁止并发发送的只读标记（单独模块 ../atoms/session-commands-atoms，需单独桩）。
		sessionReloadingByIdAtom: {},
		// DSH 发送拦截门读取的只读 atom（初值 installed，测试按需改写）。
		dshRuntimeStatusAtom: {},
		openSettingsAtom: {},
		// dev 新增：新回合折叠节拍、会话消息缓存（useSessionSend 在发送成功后写入/失效）。
		bumpNewTurnCollapseTickAtom: {},
		patchSessionLocalMessagesAtom: {},
		sessionMessagesCacheAtom: {},
		// 拒绝分支要撤掉乐观气泡：调用模块级纯函数 removePendingUserMessages。
		// 缺它是硬错（TypeError 被外层 catch 吞成 unknown），必须补真实实现。
		removePendingUserMessages: (messages, pendingRequestId) => messages.filter((message) => !(message.id === pendingRequestId && message.meta?.pendingUserMessage === true)),
	};
	const state = new Map([
		[atoms.currentSessionIdAtom, initial.currentSessionId],
		[atoms.activeBrowserAnnotationsAtom, createStore().get(atoms.activeBrowserAnnotationsAtom)],
		[atoms.sessionDraftByIdAtom, { ...(initial.drafts ?? {}) }],
		[atoms.sessionAttachmentsByIdAtom, { ...(initial.attachments ?? {}) }],
		[atoms.sessionQuotesByIdAtom, { ...(initial.quotes ?? {}) }],
		[atoms.sessionComposerModeByIdAtom, { ...(initial.modes ?? {}) }],
		[atoms.sessionRuntimeByIdAtom, { ...(initial.runtimes ?? {}) }],
		[atoms.sessionSendStateByIdAtom, {}],
		[atoms.sessionReloadingByIdAtom, {}],
		[atoms.sessionRecordsAtom, { ...(initial.records ?? {}) }],
		[atoms.sideChatPendingContextByIdAtom, {}],
		[atoms.dshRuntimeStatusAtom, { state: "installed" }],
		[atoms.sessionMessagesCacheAtom, {}],
		[atoms.bumpNewTurnCollapseTickAtom, 0],
	]);
	// DSH runtime 拦截时弹的「去安装」提示（showDshRuntimeBlockHint 的替身）。
	const hints = [];
	const setAtom = (atom, input) => {
		if (atom === atoms.activeBrowserAnnotationsAtom) {
			state.set(atom, input);
		} else if (atom === atoms.setSessionDraftAtom) {
			const next = { ...state.get(atoms.sessionDraftByIdAtom) };
			const current = next[input.sessionId] ?? "";
			const value = typeof input.value === "function" ? input.value(current) : input.value;
			if (value) next[input.sessionId] = value;
			else delete next[input.sessionId];
			state.set(atoms.sessionDraftByIdAtom, next);
		} else if (atom === atoms.setSessionAttachmentsAtom) {
			const next = { ...state.get(atoms.sessionAttachmentsByIdAtom) };
			const current = next[input.sessionId] ?? [];
			const value = typeof input.value === "function" ? input.value(current) : input.value;
			if (value.length) next[input.sessionId] = value;
			else delete next[input.sessionId];
			state.set(atoms.sessionAttachmentsByIdAtom, next);
		} else if (atom === atoms.setSessionQuotesAtom) {
			// 引用快照仓写入（发送清屏时随之清空）；与 draft 同构的函数式更新
			const next = { ...state.get(atoms.sessionQuotesByIdAtom) };
			const current = next[input.sessionId] ?? {};
			const value = typeof input.value === "function" ? input.value(current) : input.value;
			if (Object.keys(value).length > 0) next[input.sessionId] = value;
			else delete next[input.sessionId];
			state.set(atoms.sessionQuotesByIdAtom, next);
		} else if (atom === atoms.patchSessionLocalMessagesAtom) {
			const cache = state.get(atoms.sessionMessagesCacheAtom);
			const current = cache[input.sessionId];
			const previous = current?.messages ?? [];
			const messages = input.update(previous);
			if (messages !== previous) state.set(atoms.sessionMessagesCacheAtom, { ...cache, [input.sessionId]: { source: "runtime", ...current, messages } });
		} else if (atom === atoms.setSessionSendStateAtom) {
			// 只认 sessionSendStateByIdAtom 一份真源：dev 的 isCurrentRequest 会回读它比对 requestId，
			// 测试里若另有 "sendStates" 副本，两边就会分叉（曾导致 rejected 被误判成 unknown）。
			const next = { ...state.get(atoms.sessionSendStateByIdAtom) };
			if (input.state.status === "idle") delete next[input.sessionId];
			else next[input.sessionId] = input.state;
			state.set(atoms.sessionSendStateByIdAtom, next);
			state.set("sendStates", next);
		}
	};
	const module = compile("src/renderer/src/hooks/useSessionSend.ts", {
		react: { useRef: (value) => ({ current: value }) },
		jotai: {
			useAtomValue: (atom) => state.get(atom),
			useSetAtom: (atom) => (input) => setAtom(atom, input),
			useStore: () => ({ get: (atom) => state.get(atom), set: (atom, input) => setAtom(atom, input) }),
		},
		"../atoms": atoms,
		"../utils/rendererLog": { logFromRenderer() {} },
		"../atoms/session-message-cache-atoms": { patchSessionLocalMessagesAtom: atoms.patchSessionLocalMessagesAtom },
		"../atoms/session-commands-atoms": { sessionReloadingByIdAtom: atoms.sessionReloadingByIdAtom },
		"../composerBehavior": composerBehavior,
		"../components/session/composer/quoteChip": quoteChip,
		"../utils/browserAnnotationDraft": browserAnnotationDraft,
		"../../../shared/browserAnnotation": browserAnnotation,
		"../i18n": {
			translateI18nDescriptor: (_descriptor, fallback) => fallback,
			t: (key) => key,
		},
		// DSH 发送拦截：真实纯函数 + 提示替身（记录调用，不真弹 sonner toast）。
		"../../../shared/types/dshRuntime": { dshSendBlockReason },
		// `/login` 拦截后的入口：记录调用参数，断言「没被当普通消息发出去」。
		"../utils/composerSlashCommand": { classifyComposerSlashCommand },
		"../utils/dshRuntimeHint": {
			// useSessionSend 顶部还解构了 DSH_INSTALL_SETTINGS_TARGET / maybeHintMissingDshRunnerNode
			// （后者在 DSH 会话放行后调用，探测本机 Node）；测试环境 desktopApi 不存在，桩为 no-op。
			DSH_INSTALL_SETTINGS_TARGET: { tab: "common", pane: "config", backendPane: "dsh" },
			showDshRuntimeBlockHint: (_openSettings, state, reason) => {
				hints.push({ state, reason });
			},
			maybeHintMissingDshRunnerNode: () => {},
		},
		"./session/composerSendGuards": sendGuards,
	});
	return {
		state,
		atoms,
		hints,
		send: (options) => module.useSessionSend(options).send,
	};
}

test("the real send state machine snapshots multiline atom text", async () => {
	const harness = createSendHarness({ drafts: { "session-a": "first\nsecond" } });
	const deferred = createDeferred();
	let submitted;
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		sendPrompt: async (input) => {
			submitted = input;
			return deferred.promise;
		},
	});
	const pending = send();
	assert.equal(submitted.message, "first\nsecond");
	deferred.resolve({ accepted: true });
	await pending;
});

test("the real send state machine preserves input typed during a rejected delivery", async () => {
	const harness = createSendHarness({ drafts: { "session-a": "first\nsecond" } });
	const deferred = createDeferred();
	// dev 起首次发送在 ensureSessionId 之前就发「activating」并就地清空草稿
	// （publishOptimisticSubmission → clearComposerSnapshot）。所以「发送期间用户继续输入」
	// 必须发生在 in-flight 窗口内：在 sendPrompt 里写入，才与真实时序一致。
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		sendPrompt: async () => {
			harness.state.set(harness.atoms.sessionDraftByIdAtom, { "session-a": "new\ninput" });
			return deferred.promise;
		},
	});
	const pending = send();
	await Promise.resolve();
	deferred.resolve({ accepted: false, delivery: "rejected", error: "rejected" });
	await pending;
	assert.equal(harness.state.get(harness.atoms.sessionDraftByIdAtom)["session-a"], "first\nsecond\n\nnew\ninput");
	assert.equal(harness.state.get(harness.atoms.sessionSendStateByIdAtom)["session-a"].status, "error");
});

test("the real send state machine handles pure images, double clicks, and unknown delivery", async () => {
	const image = { type: "image", data: "x", mimeType: "image/png" };
	const imageHarness = createSendHarness({ attachments: { "session-a": [image] } });
	let imageCalls = 0;
	const imageSend = imageHarness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		sendPrompt: async (input) => {
			imageCalls += 1;
			assert.deepEqual(JSON.parse(JSON.stringify(input.images)), [image]);
			return { accepted: true };
		},
	});
	await imageSend();
	assert.equal(imageCalls, 1);

	const clickHarness = createSendHarness({ drafts: { "session-a": "once" } });
	const clickDeferred = createDeferred();
	let clickCalls = 0;
	const clickSend = clickHarness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		sendPrompt: async () => {
			clickCalls += 1;
			return clickDeferred.promise;
		},
	});
	const first = clickSend();
	const second = clickSend();
	assert.equal(clickCalls, 1);
	clickDeferred.resolve({ accepted: true });
	await Promise.all([first, second]);

	const unknownHarness = createSendHarness({ drafts: { "session-a": "maybe" } });
	let unknownCalls = 0;
	const unknownSend = unknownHarness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		sendPrompt: async () => {
			unknownCalls += 1;
			return { accepted: false, delivery: "unknown", error: "timeout" };
		},
	});
	await unknownSend();
	assert.equal(unknownHarness.state.get(unknownHarness.atoms.sessionDraftByIdAtom)["session-a"], undefined);
	const unknownState = unknownHarness.state.get("sendStates")["session-a"];
	assert.equal(unknownState.status, "unknown");
	assert.equal(unknownState.unknownSnapshot.message, "maybe");
	assert.equal(unknownState.unknownSnapshot.images, undefined);
	assert.equal(unknownCalls, 1, "unknown delivery must never auto-retry");
});

test("interrupted ACP turns keep the non-retryable snapshot and show the turn reason rather than a transport warning", async () => {
	for (const i18nKey of ["acp.stallForceStopped", "acp.turnTimeout", "acp.abortForceStopped", "acp.turnInterrupted", "acp.turnFailed", "diagnostic.promptDeliveryUnknown"]) {
		const harness = createSendHarness({ drafts: { "session-a": "task" } });
		const send = harness.send({
			sessionId: "session-a",
			getTemplates: () => [],
			sendPrompt: async () => ({ accepted: false, delivery: "unknown", error: "reason", i18nKey }),
		});
		await send();
		const state = harness.state.get("sendStates")["session-a"];
		assert.equal(state.status, "unknown");
		assert.equal(state.unknownSnapshot.message, "task");
		assert.equal(state.error, "reason");
		assert.equal(Boolean(state.turnInterrupted), i18nKey !== "diagnostic.promptDeliveryUnknown");
		assert.equal(harness.state.get(harness.atoms.sessionDraftByIdAtom)["session-a"], undefined);
	}
});

test("a pre-send Chat surface promotes once and only sends through its real Session", async () => {
	const bootstrapId = "renderer:chat-bootstrap";
	const realSessionId = "catalog-session";
	const harness = createSendHarness({ drafts: { [bootstrapId]: "start after send" } });
	const promotion = createDeferred();
	let promotionCalls = 0;
	let submitted;
	const send = harness.send({
		sessionId: bootstrapId,
		getTemplates: () => [],
		compact: async () => undefined,
		ensureSessionId: async (sourceSessionId) => {
			promotionCalls += 1;
			assert.equal(sourceSessionId, bootstrapId);
			const targetSessionId = await promotion.promise;
			// 与真实 ensureSessionId 一致：提升会同步搬迁在途 requestId，而不只返回 ID。
			const sendStates = { ...harness.state.get(harness.atoms.sessionSendStateByIdAtom) };
			sendStates[targetSessionId] = sendStates[sourceSessionId];
			delete sendStates[sourceSessionId];
			harness.state.set(harness.atoms.sessionSendStateByIdAtom, sendStates);
			harness.state.set("sendStates", sendStates);
			return targetSessionId;
		},
		sendPrompt: async (input) => {
			submitted = input;
			return { accepted: true };
		},
	});

	const first = send();
	const second = send();
	assert.equal(promotionCalls, 1, "double-clicking cannot create two Catalog Sessions");
	promotion.resolve(realSessionId);
	await Promise.all([first, second]);
	assert.equal(submitted.sessionId, realSessionId);
	assert.equal(submitted.message, "start after send");
});

test("Composer identity is session-only and send snapshots address the captured Session", () => {
	const source = sendSource();
	assert.match(source, /sessionId: string/);
	assert.match(source, /const sourceSessionId = options\.sessionId/);
	assert.match(source, /setSendState\(\{\s*sessionId/);
	assert.match(source, /sendPrompt\(\{\s*sessionId,\s*requestId/);
	assert.match(source, /store\.get\(sessionDraftByIdAtom\)\[sourceSessionId\]/);
	assert.match(source, /store\.get\(sessionAttachmentsByIdAtom\)\[sourceSessionId\]/);
	assert.match(source, /options\.ensureSessionId\s*\? await options\.ensureSessionId\(sourceSessionId\)/);
	assert.doesNotMatch(source, /selectedSessionId|getComposerText|liveDraftsRef|runtimeAgentId\?:/);
	assert.doesNotMatch(source, /setActiveAgentId/);
	assert.equal(source.match(/options\.resetComposerUi\?\.\(\)/g)?.length, 1, "resetComposerUi 必须统一走 resetComposerEphemeralUi 收口");
});

test("A/B switching cannot clear or restore the other Session draft", async () => {
	const drafts = { a: "#qabcdef 请解释", b: "B 的草稿" };
	const attachments = { a: [{ type: "image", data: "a", mimeType: "image/png" }], b: [{ type: "image", data: "b", mimeType: "image/png" }] };
	const quotes = { a: { qabcdef: { id: "qabcdef", text: "原文", messageId: "m1", createdAt: 1 } } };
	const { atoms, state, send } = createSendHarness({ currentSessionId: "a", drafts, attachments, quotes });
	const delivery = createDeferred();
	let submitted;
	let resets = 0;
	const submit = send({
		sessionId: "a",
		getTemplates: () => [],
		resetComposerUi: () => resets++,
		sendPrompt: (input) => {
			submitted = input;
			return delivery.promise;
		},
	});
	state.set(atoms.currentSessionIdAtom, "b");
	const annotations = pendingBrowserAnnotations();
	state.set(atoms.activeBrowserAnnotationsAtom, annotations);
	const pending = submit();
	assert.equal(state.get(atoms.activeBrowserAnnotationsAtom), annotations);
	assert.equal(submitted.sessionId, "a");
	assert.equal(submitted.message, '<quoted_context label="原文" message_id="m1">\n原文\n</quoted_context>\n\n请解释');
	assert.deepEqual(Array.from(submitted.images), attachments.a);
	assert.deepEqual(state.get(atoms.sessionDraftByIdAtom), { b: drafts.b });
	assert.deepEqual(state.get(atoms.sessionAttachmentsByIdAtom), { b: attachments.b });
	assert.deepEqual(state.get(atoms.sessionQuotesByIdAtom), {});
	assert.equal(resets, 1);
	delivery.resolve({ accepted: false, delivery: "rejected", error: "rejected" });
	await pending;
	assert.equal(state.get(atoms.sessionSendStateByIdAtom).a.status, "error");
	assert.deepEqual(state.get(atoms.sessionDraftByIdAtom), drafts);
	assert.deepEqual(Array.from(state.get(atoms.sessionAttachmentsByIdAtom).a), attachments.a);
	assert.equal(state.get(atoms.sessionAttachmentsByIdAtom).b, attachments.b);
	assert.deepEqual({ ...state.get(atoms.sessionQuotesByIdAtom).a }, quotes.a);
	assert.equal(state.get(atoms.sessionQuotesByIdAtom).b, undefined);
	assert.equal(state.get(atoms.activeBrowserAnnotationsAtom), annotations);
	assert.equal(resets, 1);
});

function pendingBrowserAnnotations() {
	const rect = { x: 0, y: 0, width: 20, height: 20 };
	const page = { url: "https://example.test/", title: "Test", viewport: { width: 800, height: 600 }, scroll: { x: 0, y: 0 }, devicePixelRatio: 1, device: "pc" };
	const target = { kind: "region", rect, documentRect: rect };
	const screenshot = { data: "shot", mimeType: "image/jpeg", width: 20, height: 20, cssWidth: 20, cssHeight: 20 };
	return { tabId: "tab-b", url: page.url, items: [{ id: "ann-b", index: 1, comment: "B 的批注", page, target, screenshot }] };
}

test("快捷消息保留当前栏批注和输入框状态，普通发送被拒后截图只随批注恢复", async () => {
	const { atoms, state, send } = createSendHarness({ currentSessionId: "b", drafts: { b: "B 的草稿" } });
	const annotations = pendingBrowserAnnotations();
	state.set(atoms.activeBrowserAnnotationsAtom, annotations);
	let resets = 0;
	const submissions = [];
	const submit = send({
		sessionId: "b",
		getTemplates: () => [],
		resetComposerUi: () => resets++,
		sendPrompt: async (input) => {
			submissions.push(input);
			return { accepted: false, delivery: "rejected", error: "rejected" };
		},
	});
	await submit(undefined, "继续");
	assert.equal(submissions[0].message, "继续");
	assert.equal(submissions[0].images, undefined);
	assert.equal(state.get(atoms.activeBrowserAnnotationsAtom), annotations);
	assert.equal(state.get(atoms.sessionDraftByIdAtom).b, "B 的草稿");
	assert.equal(resets, 0);
	const pending = submit();
	assert.equal(state.get(atoms.activeBrowserAnnotationsAtom).items.length, 0);
	assert.equal(resets, 1);
	await pending;
	assert.match(submissions[1].message, /^B 的草稿[\s\S]*B 的批注$/);
	assert.deepEqual(
		Array.from(submissions[1].images, (image) => image.data),
		["shot"],
	);
	assert.equal(state.get(atoms.sessionSendStateByIdAtom).b.status, "error");
	assert.equal(state.get(atoms.sessionDraftByIdAtom).b, "B 的草稿");
	assert.equal(state.get(atoms.sessionAttachmentsByIdAtom).b, undefined);
	assert.deepEqual(JSON.parse(JSON.stringify(state.get(atoms.activeBrowserAnnotationsAtom))), annotations);
});

test("sending-time input is appended after a rejected snapshot without losing images", () => {
	const { mergeRejectedComposerDraft, mergeRejectedComposerImages } = loadSendHelpers();
	assert.equal(mergeRejectedComposerDraft("first", "new input"), "first\n\nnew input");
	const oldImage = { type: "image", data: "old", mimeType: "image/png" };
	const newImage = { type: "image", data: "new", mimeType: "image/png" };
	assert.equal(JSON.stringify(mergeRejectedComposerImages([oldImage], [newImage])), JSON.stringify([oldImage, newImage]));
});

test("pure image submissions and double-click sends are guarded", () => {
	const { createSessionSendLock, hasComposerSubmission } = loadSendHelpers();
	assert.equal(hasComposerSubmission("", [{ type: "image", data: "x", mimeType: "image/png" }]), true);
	assert.equal(hasComposerSubmission("  ", []), false);
	const lock = createSessionSendLock();
	assert.equal(lock.claim("session-a"), true);
	assert.equal(lock.claim("session-a"), false);
	assert.equal(lock.claim("session-b"), true, "A/B sessions have isolated send locks");
	lock.release("session-a");
	assert.equal(lock.claim("session-a"), true);
});

test("unknown delivery is terminal and is not folded into rejected recovery", () => {
	const { classifySessionPromptResult } = loadSendHelpers();
	assert.equal(classifySessionPromptResult({ accepted: true }), "accepted");
	assert.equal(classifySessionPromptResult({ accepted: false, delivery: "rejected", error: "no" }), "rejected");
	assert.equal(classifySessionPromptResult({ accepted: false, delivery: "unknown", error: "timeout" }), "unknown");
	const source = sendSource();
	// 块边界不能假设 6 空格缩进（formatter 统一为 tab）：用行首空白无关的 } else { 锚点。
	const unknownBranch = source.match(/else if \(outcome === "unknown"\) \{[\s\S]*?\n[\t ]*\} else \{/)?.[0] ?? "";
	assert.doesNotMatch(unknownBranch, /restoreRejectedSnapshot/);
	// 类型成员可能被格式化换行且可选标记写法不同：容忍空白与长度。
	assert.match(unknownBranch, /unknownSnapshot\??: \{[\s\S]{0,160}?message/);
});

test("ComposerArea keeps legacy runtime queue outside the Session draft leaf", () => {
	assert.match(areaSource(), /queuePanel\?: ReactNode/);
	assert.match(areaSource(), /\{props\.queuePanel\}/);
	assert.doesNotMatch(areaSource(), /queuedPromptQueue/);
	assert.doesNotMatch(areaSource(), /from ["']\.\.\/\.\.\/App["']/);
	assert.doesNotMatch(readFileSync("src/renderer/src/hooks/useSessionComposerController.ts", "utf8"), /queuedPromptQueue/);
});

test("first send publishes activating feedback before Session promotion", async () => {
	const harness = createSendHarness({ drafts: { "session-a": "首条消息" } });
	const promotion = createDeferred();
	let submitted = false;
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		ensureSessionId: () => promotion.promise,
		sendPrompt: async () => {
			submitted = true;
			return { accepted: true };
		},
	});
	const sending = send();
	assert.equal(harness.state.get(harness.atoms.sessionSendStateByIdAtom)["session-a"].status, "activating");
	assert.equal(harness.state.get(harness.atoms.sessionMessagesCacheAtom)["session-a"].messages[0].text, "首条消息");
	assert.equal(harness.state.get(harness.atoms.sessionDraftByIdAtom)["session-a"] ?? "", "");
	assert.equal(submitted, false);
	promotion.resolve("session-a");
	await sending;
	assert.equal(submitted, true);
});

test("runtime widgets require the current Session binding generation", () => {
	const { sameRuntimeHandle, isCoherentComposerRuntimeUi } = compile("src/renderer/src/components/session/ComposerRuntimeIntegrations.tsx", {
		react: {},
		jotai: {},
	});
	assert.equal(sameRuntimeHandle({ agentId: "a", runtimeGeneration: 2 }, { agentId: "a", runtimeGeneration: 2 }), true);
	assert.equal(sameRuntimeHandle({ agentId: "a", runtimeGeneration: 2 }, { agentId: "a", runtimeGeneration: 1 }), false);
	assert.equal(isCoherentComposerRuntimeUi({ agentId: "a", runtimeGeneration: 2 }, { agentId: "a", runtimeGeneration: 1 }), false);
	assert.equal(isCoherentComposerRuntimeUi(undefined, { agentId: "a", runtimeGeneration: 2 }), false);
	assert.match(runtimeSource(), /runtimeUi\.agentId === runtime\.agentId/);
	assert.match(runtimeSource(), /runtimeUi\.runtimeGeneration === runtime\.runtimeGeneration/);
	assert.match(runtimeSource(), /const sequence = \+\+botRequestSequenceRef\.current/);
	assert.match(runtimeSource(), /getSessionBot\(props\.sessionId\)/);
	assert.match(runtimeSource(), /activeSessionId=\{props\.sessionId\}/);
	assert.doesNotMatch(runtimeSource(), /getSessionBot\(expected\.agentId\)/);
});

// 回归（打开历史会话点飞书连接不启动 Agent）：setRuntimeBot 不得在无 runtime 时拦截请求——
// 主进程 feishuSessionBotSet 会自动启动 runtime 并绑定；只有请求期间 runtime 被替换才丢弃结果。
test("setRuntimeBot forwards Feishu binding even without a runtime handle", () => {
	const src = runtimeSource();
	// 块结束边界不能假设两空格缩进（formatter 统一为 tab）：用行首缩进无关的 } 锚点。
	const block = src.match(/async function setRuntimeBot[\s\S]*?return result;\n[\t ]*\}/)?.[0] ?? "";
	assert.ok(block, "setRuntimeBot must exist");
	// 不再有无 runtime 即 return 的守卫
	assert.doesNotMatch(block, /if \(!expected\) return;/);
	assert.doesNotMatch(block, /if \(!expected\) \{?\s*return/);
	// 请求始终发往主进程
	assert.match(block, /feishu\.setSessionBot\(sessionId, botId\)/);
	// 无 expected 时结果必须生效；有 expected 时仍防 A→B 替换竞态
	assert.match(block, /if \(!expected \|\| sameRuntimeHandle\(runtimeHandleRef\.current, expected\)\) \{/);
});

test("a delayed same-generation editor command cannot overwrite a user edit", () => {
	const { createComposerDraftGuard, markComposerDraftMutation, canApplyRuntimeEditorText } = loadControllerHelpers();
	let guard = createComposerDraftGuard({
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 4,
		draft: "",
	});
	assert.equal(
		canApplyRuntimeEditorText(guard, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 4,
			currentDraft: "",
		}),
		true,
	);
	guard = markComposerDraftMutation(guard);
	assert.equal(
		canApplyRuntimeEditorText(guard, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 4,
			currentDraft: "user edit",
		}),
		false,
	);
	assert.equal(
		canApplyRuntimeEditorText(
			createComposerDraftGuard({
				sessionId: "session-a",
				agentId: "agent-a",
				runtimeGeneration: 5,
				draft: "",
			}),
			{
				sessionId: "session-a",
				agentId: "agent-a",
				runtimeGeneration: 5,
				currentDraft: "",
			},
		),
		true,
	);
});

test("deferred template results are accepted only for the current Session/project key", async () => {
	const { createLatestRequestGate } = loadControllerHelpers();
	const gate = createLatestRequestGate();
	const a = createDeferred();
	const b = createDeferred();
	const aToken = gate.begin("session-a:project-a");
	const bToken = gate.begin("session-b:project-b");
	const accepted = [];
	a.promise.then((value) => {
		if (gate.isCurrent(aToken)) accepted.push(value);
	});
	b.promise.then((value) => {
		if (gate.isCurrent(bToken)) accepted.push(value);
	});
	a.resolve("templates-a");
	b.resolve("templates-b");
	await Promise.all([a.promise, b.promise]);
	assert.deepEqual(accepted, ["templates-b"]);
});

test("selected Session reference messages zip original indices with compressed messages", () => {
	const { createSessionReferenceSelection, selectedSessionReferenceMessages } = loadControllerHelpers();
	const selection = createSessionReferenceSelection(
		[1, 4],
		[
			{ role: "user", content: "selected one", timestamp: 1 },
			{ role: "assistant", content: "selected four", timestamp: 4 },
		],
	);
	assert.deepEqual(JSON.parse(JSON.stringify(selectedSessionReferenceMessages(selection))), [
		{ role: "user", content: "selected one", timestamp: 1 },
		{ role: "assistant", content: "selected four", timestamp: 4 },
	]);
	assert.equal(selection.entries[0].index, 1);
	assert.equal(selection.entries[1].index, 4);
});

test("DSH busy send defaults to followUp; menu insert is explicit steer", () => {
	const controller = readFileSync("src/renderer/src/hooks/useSessionComposerController.ts", "utf8");
	const promptDispatch = readFileSync("src/renderer/src/hooks/session/useSessionPromptDispatch.ts", "utf8");
	// Enter / 主发送按钮：忙碌投递走统一策略（设置项 busySendDelivery；ACP 额外传后端提示）。
	// 第三参为可选后端参数，正则不要求紧跟收尾括号（a87fe0d75 加参后此断言曾误报绿红）。
	assert.match(controller, /resolveBusySendDelivery\(\s*isBusy,\s*store\.get\(busySendDeliveryAtom\)/);
	// 非队列入口（submitPromptSnapshot）同样走统一策略，不按后端分叉。
	assert.match(promptDispatch, /resolveBusySendDelivery\(/);
});

test("image handling keeps GIFs lossless and rejects unsupported/oversized files", () => {
	const source = readFileSync("src/renderer/src/utils/composerImages.ts", "utf8");
	const helpers = loadImageHelpers();
	assert.equal(JSON.stringify(helpers.dataUrlToImageContent("data:image/png;base64,abc", "image/jpeg")), JSON.stringify({ type: "image", data: "abc", mimeType: "image/png" }));
	assert.match(source, /if \(file\.type === "image\/gif"\) return requireImageData\(await fileToImageContent\(file\)\)/);
	assert.match(source, /file\.size <= 0/);
	assert.match(source, /COMPOSER_IMAGE_MAX_BYTES/);
});

test("/new is intercepted as a desktop session create, not sent to pi", async () => {
	const harness = createSendHarness({ drafts: { "session-a": "/new" } });
	let sendPromptCalls = 0;
	let createCalls = 0;
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		createNewSession: async () => {
			createCalls += 1;
		},
		sendPrompt: async () => {
			sendPromptCalls += 1;
			return { accepted: true };
		},
	});
	await send();
	assert.equal(createCalls, 1);
	assert.equal(sendPromptCalls, 0);
	assert.equal(harness.state.get(harness.atoms.sessionDraftByIdAtom)["session-a"], undefined);
});

test("/login opens the provider login dialog instead of being sent to pi", async () => {
	const harness = createSendHarness({ drafts: { "session-a": "/login anthropic" } });
	let sendPromptCalls = 0;
	const opened = [];
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		openProviderLogin: (providerId) => {
			opened.push(providerId);
		},
		sendPrompt: async () => {
			sendPromptCalls += 1;
			return { accepted: true };
		},
	});
	await send();
	// 回归背景：`/login` 以前落进普通发送分支被模型「回答」，这里锁住三条边界。
	assert.equal(sendPromptCalls, 0, "login must not reach sendPrompt");
	assert.deepEqual(opened, ["anthropic"], "provider argument is forwarded");
	assert.equal(harness.state.get(harness.atoms.sessionDraftByIdAtom)["session-a"], undefined, "draft is cleared like /new");
	// sendStates 在从未发送过的会话上是空值：用可选链断言「没被占用」。
	assert.equal(harness.state.get("sendStates")?.["session-a"], undefined, "login must not occupy the send lock");
});

test("a bare /login without provider still opens the dialog", async () => {
	const harness = createSendHarness({ drafts: { "session-a": "/login" } });
	const opened = [];
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		openProviderLogin: (providerId) => {
			opened.push(providerId);
		},
		sendPrompt: async () => ({ accepted: true }),
	});
	await send();
	assert.deepEqual(opened, [undefined]);
});

test("DSH session send is blocked with a friendly hint when runtime is missing", async () => {
	const harness = createSendHarness({
		drafts: { "session-a": "hello dsh" },
		records: { "session-a": { id: "session-a", backend: "dsh" } },
	});
	harness.state.set(harness.atoms.dshRuntimeStatusAtom, { state: "notInstalled" });
	let sendPromptCalls = 0;
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		sendPrompt: async () => {
			sendPromptCalls += 1;
			return { accepted: true };
		},
	});
	await send();
	// 拦截发生在发送前：不发 RPC、不发布乐观气泡、不占发送锁，草稿保留供装好重试。
	assert.equal(sendPromptCalls, 0, "runtime-missing dsh send must not reach sendPrompt");
	assert.equal(harness.state.get("sendStates")["session-a"].status, "error");
	assert.equal(harness.hints.length, 1, "must show the install hint");
	assert.equal(harness.hints[0].state, "notInstalled");
	assert.equal(harness.state.get(harness.atoms.sessionDraftByIdAtom)["session-a"], "hello dsh", "draft must survive the block for retry after install");
});

test("DSH session send blocks with broken reason when runtime is broken", async () => {
	const harness = createSendHarness({
		drafts: { "session-a": "ping" },
		records: { "session-a": { id: "session-a", backend: "dsh" } },
	});
	harness.state.set(harness.atoms.dshRuntimeStatusAtom, {
		state: "broken",
		reason: "version mismatch",
	});
	let sendPromptCalls = 0;
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		sendPrompt: async () => {
			sendPromptCalls += 1;
			return { accepted: true };
		},
	});
	await send();
	assert.equal(sendPromptCalls, 0);
	assert.deepEqual(harness.hints[0], { state: "broken", reason: "version mismatch" });
});

test("DSH session send passes through when runtime is installed or checking", async () => {
	for (const state of ["installed", "checking"]) {
		const harness = createSendHarness({
			drafts: { "session-a": "hello dsh" },
			records: { "session-a": { id: "session-a", backend: "dsh" } },
		});
		harness.state.set(harness.atoms.dshRuntimeStatusAtom, { state });
		let sendPromptCalls = 0;
		const send = harness.send({
			sessionId: "session-a",
			getTemplates: () => [],
			compact: async () => undefined,
			sendPrompt: async () => {
				sendPromptCalls += 1;
				return { accepted: true };
			},
		});
		await send();
		assert.equal(sendPromptCalls, 1, `${state} must not block the send`);
		assert.equal(harness.hints.length, 0, `${state} must not show the install hint`);
	}
});

test("/compact releases the send lock so a follow-up prompt can send", async () => {
	const harness = createSendHarness({
		drafts: { "session-a": "/compact" },
		runtimes: {
			"session-a": { agentId: "agent-a", runtimeGeneration: 1 },
		},
	});
	let compactCalls = 0;
	let sendPromptCalls = 0;
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => {
			compactCalls += 1;
		},
		sendPrompt: async () => {
			sendPromptCalls += 1;
			return { accepted: true };
		},
	});
	await send();
	assert.equal(compactCalls, 1);
	assert.equal(sendPromptCalls, 0);
	harness.state.set(harness.atoms.sessionDraftByIdAtom, { "session-a": "after compact" });
	await send();
	assert.equal(sendPromptCalls, 1, "/compact must not leave sendingSessionIdsRef occupied");
});

for (const behavior of ["steer", "followUp"]) {
	test(`等待模板时 ${behavior} 入队保留后续草稿、图片和引用`, async () => {
		const oldImage = { type: "image", data: "old", mimeType: "image/png" };
		const newImage = { type: "image", data: "new", mimeType: "image/png" };
		const harness = createSendHarness({ drafts: { "session-a": "/review topic" }, attachments: { "session-a": [oldImage] } });
		const deferred = createDeferred();
		const queued = [];
		let resets = 0;
		const send = harness.send({
			sessionId: "session-a",
			getTemplates: () => [],
			compact: async () => undefined,
			ensureSessionId: async () => "session-a",
			ensureTemplates: () => deferred.promise,
			resetComposerUi: () => {
				resets += 1;
			},
			enqueue: (_id, snapshot) => {
				queued.push(snapshot);
				return true;
			},
			sendPrompt: async () => assert.fail("busy prompt must enqueue"),
		});
		const sending = send(behavior);
		harness.state.set(harness.atoms.sessionDraftByIdAtom, { "session-a": "下一条草稿" });
		harness.state.set(harness.atoms.sessionAttachmentsByIdAtom, { "session-a": [newImage] });
		harness.state.set(harness.atoms.sessionQuotesByIdAtom, { "session-a": { next: { text: "新引用" } } });
		deferred.resolve();
		await sending;
		assert.equal(queued.length, 1);
		assert.equal(queued[0].message, "/review topic");
		assert.equal(queued[0].images[0], oldImage);
		assert.equal(harness.state.get(harness.atoms.sessionDraftByIdAtom)["session-a"], "下一条草稿");
		assert.deepEqual(harness.state.get(harness.atoms.sessionAttachmentsByIdAtom)["session-a"], [newImage]);
		assert.equal(harness.state.get(harness.atoms.sessionQuotesByIdAtom)["session-a"].next.text, "新引用");
		assert.equal(resets, 1, "only reset when the submitted snapshot is consumed");
	});
}

test("排队准备期间连按发送不会重复提交同一份草稿", async () => {
	const harness = createSendHarness({ drafts: { "session-a": "第一条" } });
	const deferred = createDeferred();
	const queued = [];
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		ensureTemplates: () => deferred.promise,
		enqueue: (_id, snapshot) => {
			queued.push(snapshot);
			return true;
		},
		sendPrompt: async () => assert.fail("busy prompt must enqueue"),
	});
	const first = send("followUp");
	const duplicate = send("followUp");
	deferred.resolve();
	await Promise.all([first, duplicate]);
	assert.equal(queued.length, 1);
});

test("排队也经过真实会话引用展开，队列持有自包含上下文", async () => {
	const harness = createSendHarness({ drafts: { "session-a": "比较 &参考会话 的实现" } });
	let queued;
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		prepareMessage: (message) => expandSessionReferences(message, [{ id: "reference", name: "参考会话" }], () => "参考会话完整正文"),
		enqueue: (_id, snapshot) => {
			queued = snapshot;
			return true;
		},
		sendPrompt: async () => assert.fail("busy prompt must enqueue"),
	});
	await send("followUp");
	assert.equal(queued.message, '比较 <referenced_session name="参考会话">\n参考会话完整正文\n</referenced_session> 的实现');
	assert.equal(queued.displayText, "比较 &参考会话 的实现");
});

for (const failure of ["reference", "empty-template", "enqueue"]) {
	test(`排队准备失败 ${failure} 时恢复本次草稿并保留新输入`, async () => {
		const oldImage = { type: "image", data: "old", mimeType: "image/png" };
		const newImage = { type: "image", data: "new", mimeType: "image/png" };
		const harness = createSendHarness({ drafts: { "session-a": "/empty topic" }, attachments: { "session-a": [oldImage] } });
		const deferred = createDeferred();
		const errors = [];
		let queued = 0;
		const send = harness.send({
			sessionId: "session-a",
			compact: async () => undefined,
			getTemplates: () => (failure === "empty-template" ? [{ name: "empty", path: "/empty.md", description: "", content: "" }] : []),
			ensureTemplates: () => deferred.promise,
			prepareMessage: async (message) => {
				if (failure === "reference") throw new Error("reference failed");
				return message;
			},
			enqueue: () => {
				if (failure === "enqueue") throw new Error("enqueue failed");
				queued += 1;
				return true;
			},
			showError: (message) => errors.push(message),
			sendPrompt: async () => assert.fail("failed preparation must not send"),
		});
		const sending = send("followUp");
		harness.state.set(harness.atoms.sessionDraftByIdAtom, { "session-a": "后续输入" });
		harness.state.set(harness.atoms.sessionAttachmentsByIdAtom, { "session-a": [newImage] });
		deferred.resolve();
		await sending;
		assert.equal(queued, 0);
		assert.equal(harness.state.get(harness.atoms.sessionDraftByIdAtom)["session-a"], "/empty topic\n\n后续输入");
		assert.deepEqual(Array.from(harness.state.get(harness.atoms.sessionAttachmentsByIdAtom)["session-a"]), [oldImage, newImage]);
		assert.equal(errors.length, 1);
	});
}

test("队列满后转为直接发送，不再次清空等待期间的新草稿", async () => {
	const harness = createSendHarness({ drafts: { "session-a": "本次消息" } });
	const deferred = createDeferred();
	let submitted;
	let prepares = 0;
	const send = harness.send({
		sessionId: "session-a",
		getTemplates: () => [],
		compact: async () => undefined,
		ensureTemplates: () => deferred.promise,
		prepareMessage: async (message) => {
			prepares += 1;
			return `prepared ${message}`;
		},
		enqueue: () => false,
		sendPrompt: async (input) => {
			submitted = input;
			return { accepted: true };
		},
	});
	const sending = send("steer");
	harness.state.set(harness.atoms.sessionDraftByIdAtom, { "session-a": "不要清掉的新草稿" });
	deferred.resolve();
	await sending;
	assert.equal(submitted.message, "prepared 本次消息");
	assert.equal(prepares, 1);
	assert.equal(harness.state.get(harness.atoms.sessionDraftByIdAtom)["session-a"], "不要清掉的新草稿");
});

test("quote tokens expand at the send entry before any snapshot is published", async () => {
	const quote = { id: "qabcdef", text: "原文", messageId: "m1", createdAt: 1 };
	const { atoms, state, send } = createSendHarness({ drafts: { a: "#qabcdef" }, quotes: { a: { qabcdef: quote } } });
	const errors = [];
	const submissions = [];
	const submit = send({
		sessionId: "a",
		getTemplates: () => [],
		showError: (message) => errors.push(message),
		sendPrompt: async (input) => {
			submissions.push(input);
			return { accepted: false, delivery: "unknown", error: "timeout" };
		},
	});
	await submit();
	assert.deepEqual(errors, ["app.quoteNeedsQuestion"]);
	assert.equal(submissions.length, 0);
	assert.equal(state.get(atoms.sessionMessagesCacheAtom).a, undefined);
	assert.equal(state.get(atoms.sessionDraftByIdAtom).a, "#qabcdef");
	assert.equal(state.get(atoms.sessionQuotesByIdAtom).a.qabcdef, quote);
	state.set(atoms.sessionDraftByIdAtom, { a: "#qabcdef 请解释" });
	await submit();
	const expanded = '<quoted_context label="原文" message_id="m1">\n原文\n</quoted_context>\n\n请解释';
	assert.equal(submissions.length, 1);
	assert.equal(submissions[0].message, expanded);
	assert.equal(state.get(atoms.sessionMessagesCacheAtom).a.messages[0].text, expanded);
	assert.equal(state.get(atoms.sessionSendStateByIdAtom).a.unknownSnapshot.message, expanded);
});
