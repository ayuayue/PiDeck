import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

function harness(sendPrompt) {
	const values = new Map();
	const notices = [];
	const atoms = {
		sessionRuntimeBySessionIdAtomFamily: (id) => `runtime:${id}`,
		sessionRecordByIdAtomFamily: (id) => `record:${id}`,
		currentSessionRuntimeAtom: "focused-runtime",
	};
	const { useSessionPromptDispatch } = createTsSandbox({
		globals: { crypto, Error },
		stubs: {
			// useEffect 只挂载 composer-review-annotations 事件监听，与 dispatch / busy 判定无关，沙箱内不挂 DOM 监听。
			react: { useCallback: (fn) => fn, useRef: (value) => ({ current: value }), useEffect: () => undefined },
			jotai: {},
			"../../atoms": atoms,
			"../../i18n": { t: (key) => key, translateI18nDescriptor: (descriptor) => descriptor.i18nKey },
			"../../desktopApi": { desktopApi: { sessions: { sendPrompt } } },
			"../../composerBehavior": { buildComposerPromptSubmission: (message) => ({ message }) },
		},
	})("src/renderer/src/hooks/session/useSessionPromptDispatch.ts");
	const dispatch = useSessionPromptDispatch({ store: { get: (key) => values.get(key) }, currentSessionId: "source", currentSessionIdRef: {}, activeAgentIdRef: {}, setSessionDraft() {}, showToast: (message) => notices.push(message) });
	return { values, notices, dispatch, isBusy: dispatch.isAgentCurrentlyBusy };
}

test("history resend distinguishes a known turn interruption from an unconfirmed transport failure", async () => {
	for (const i18nKey of ["acp.stallForceStopped", "acp.turnTimeout", "acp.abortForceStopped", undefined]) {
		const adapter = harness(async () => {
			if (!i18nKey) throw new Error("broken transport");
			return { accepted: false, delivery: "unknown", error: "failure", i18nKey };
		});
		adapter.values.set("record:source", { backend: "acp" });
		assert.equal(await adapter.dispatch.submitPromptSnapshot("source", "task"), "unknown");
		assert.deepEqual(adapter.notices, [i18nKey ?? "app.queuedUnknown"]);
	}
});

test("queue dispatch localizes explicit rejections separately from uncertain delivery", async () => {
	for (const delivery of ["rejected", "unknown"]) {
		const adapter = harness(async () => ({ accepted: false, delivery, error: "raw", i18nKey: "localized" }));
		await assert.rejects(adapter.dispatch.dispatchPromptSnapshot("source", "task"), { name: delivery === "unknown" ? "PromptDeliveryUnknownError" : "Error", message: "localized" });
	}
});

test("the delivery notice shows either the interrupted turn reason or the unknown delivery warning", () => {
	const { SessionDeliveryNotice } = createTsSandbox({
		stubs: { "../../i18n": { t: (key) => key }, "./composer/quoteChip": { replaceExpandedRefBlocksWithLabels: (message) => message }, "../ui-shadcn/button": { Button: "button" } },
		resolve: (specifier) => (specifier.startsWith(".") ? {} : undefined),
	})("src/renderer/src/components/session/ComposerPanels.tsx");
	for (const turnInterrupted of [true, false]) {
		const html = renderToStaticMarkup(createElement(SessionDeliveryNotice, { status: "unknown", message: "question", error: "reason", turnInterrupted }));
		assert.ok(html.includes("question") && html.includes("reason") && html.includes("common.confirm"));
		assert.equal(html.includes("app.turnInterrupted"), turnInterrupted);
		assert.equal(html.includes("app.queuedUnknown"), !turnInterrupted);
	}
});

test("history actions read their own session runtime even when another pane is focused", () => {
	const h = harness();
	h.values.set("focused-runtime", { status: "idle" });
	h.values.set("runtime:source", { status: "running" });
	h.values.set("runtime:other", { status: "idle" });
	assert.equal(h.isBusy(), true);
	assert.equal(h.isBusy("source"), true);
	assert.equal(h.isBusy("other"), false);
});

test("ACP settled turn and terminal runtimes do not retain a stale busy state", () => {
	const h = harness();
	h.values.set("record:source", { backend: "acp" });
	h.values.set("runtime:source", { status: "running", state: { isTurnActive: false } });
	assert.equal(h.isBusy(), false);
	h.values.set("runtime:source", { status: "closed", state: { isStreaming: true } });
	assert.equal(h.isBusy(), false);
});
