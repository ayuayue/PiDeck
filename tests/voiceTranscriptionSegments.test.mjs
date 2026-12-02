import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

/** Run the production hook with real WAV/insertion logic and controllable media/IPC boundaries. */
function createRecorder(t, { draft = "", from = 0, to = from } = {}) {
	const host = quickMessageHookHost();
	const live = { sessionId: "session-1", draft, from, to };
	const requests = [];
	const cancelled = [];
	const writes = [];
	const notices = [];
	const worklets = [];
	const contexts = [];
	const track = {
		stopped: false,
		stop() {
			this.stopped = true;
		},
	};
	const stream = { getTracks: () => [track] };
	const node = () => ({ connect() {}, disconnect() {} });
	class FakeAudioContext {
		state = "running";
		destination = node();
		audioWorklet = { addModule: async () => undefined };
		constructor() {
			contexts.push(this);
		}
		createMediaStreamSource() {
			return node();
		}
		createGain() {
			return { ...node(), gain: { value: 1 } };
		}
		createAnalyser() {
			return { ...node(), getFloatTimeDomainData: (buffer) => buffer.fill(0) };
		}
		async close() {
			this.state = "closed";
		}
	}
	class FakeAudioWorkletNode {
		port = {
			onmessage: null,
			messages: [],
			closed: false,
			postMessage(message) {
				this.messages.push(message);
			},
			close() {
				this.closed = true;
			},
		};
		constructor() {
			worklets.push(this);
		}
		connect() {}
		disconnect() {}
	}
	const store = { get: () => live.sessionId };
	const load = createTsSandbox({
		stubs: {
			react: host.react,
			jotai: { useStore: () => store, useAtomValue: () => 0 },
			"../atoms": { currentSessionIdAtom: {}, voiceConfigRevisionAtom: {} },
			"../desktopApi": {
				desktopApi: {
					app: { onShortcutTriggered: () => () => undefined },
					voiceTranscription: {
						getConfig: async () => ({ enabled: true, runtimeReady: true, engine: "local", cloudProvider: "openai", inputDeviceId: "" }),
						transcribe(input) {
							return new Promise((resolve) => requests.push({ input, resolve }));
						},
						cancel: async (requestId) => {
							cancelled.push(requestId);
						},
						onStreamPartial: () => () => undefined,
					},
				},
			},
			"../i18n": { t: (key) => key },
			"../utils/notice": { showNotice: (message) => notices.push(message) },
			"../utils/chatSessionBootstrap": { GUIDE_BOOTSTRAP_SESSION_ID: "guide" },
		},
		resolve: (specifier) => (specifier.endsWith("/voicePcmProcessor") ? { createVoicePcmProcessorModuleUrl: () => "blob:mock-processor" } : undefined),
		globals: { AudioContext: FakeAudioContext, AudioWorkletNode: FakeAudioWorkletNode, navigator: { mediaDevices: { getUserMedia: async () => stream } }, Blob, DOMException, Float32Array, ArrayBuffer },
	});
	const { resolveVoiceTranscriptionInsertion } = load("src/renderer/src/utils/voiceTranscriptionInsert.ts");
	const { useVoiceTranscription } = load("src/renderer/src/hooks/useVoiceTranscription.ts");
	const render = () =>
		host.render(() =>
			useVoiceTranscription({
				scopeKey: live.sessionId,
				captureTarget: () => ({ ...live }),
				applyText(target, text) {
					const result = resolveVoiceTranscriptionInsertion({ target, currentSessionId: live.sessionId, currentDraft: live.draft, text });
					if (!result.ok) return false;
					live.draft = result.value;
					// Production updates liveDomDraftRef synchronously; the DOM selection can still be old.
					writes.push({ target: { ...target }, text, caret: result.caret, draft: result.value });
					return true;
				},
			}),
		);
	const turn = async () => {
		await new Promise(setImmediate);
		return render();
	};
	const emit = (data, worklet = worklets.at(-1)) => worklet.port.onmessage({ data });
	const segment = () => emit({ type: "segment", audio: new Float32Array(8000).fill(0.2).buffer });
	t.after(() => host.unmount());
	render();
	return {
		live,
		requests,
		cancelled,
		writes,
		notices,
		worklets,
		contexts,
		track,
		render,
		turn,
		emit,
		segment,
		async start() {
			await render().start();
			assert.equal(render().state, "recording");
		},
		async respond(index, text) {
			assert.ok(requests[index], `missing IPC request ${index}`);
			requests[index].resolve({ ok: true, text });
			await turn();
		},
	};
}

for (const initial of [
	{ draft: "", from: 0, to: 0 },
	{ draft: "前文旧词尾文", from: 2, to: 4 },
]) {
	test(`PCM segments insert in order and refresh the baseline with selection ${JSON.stringify(initial)}`, async (t) => {
		const rig = createRecorder(t, initial);
		await rig.start();
		rig.segment();
		rig.segment();
		rig.segment();
		await rig.turn();
		assert.equal(rig.requests.length, 1, "queued segments must not race the first IPC request");
		assert.equal(rig.requests[0].input.mimeType, "audio/wav");
		const header = Buffer.from(rig.requests[0].input.audio);
		assert.equal(header.toString("ascii", 0, 4), "RIFF");
		assert.equal(header.readUInt32LE(24), 16000);
		await rig.respond(0, "第一句");
		assert.equal(rig.requests.length, 2);
		await rig.respond(1, "第二句");
		assert.equal(rig.requests.length, 3);
		await rig.respond(2, "第三句");
		const prefix = initial.draft.slice(0, initial.from);
		const suffix = initial.draft.slice(initial.to);
		assert.equal(rig.live.draft, `${prefix}第一句 第二句 第三句${suffix}`);
		assert.equal(rig.writes.length, 3);
		assert.deepEqual(rig.writes[1].target, { sessionId: "session-1", draft: `${prefix}第一句${suffix}`, from: prefix.length + 3, to: prefix.length + 3 });
		assert.equal(new Set(rig.requests.map(({ input }) => input.requestId)).size, 3);
		assert.deepEqual(rig.notices, []);
		rig.render().stop();
		assert.equal(rig.render().state, "transcribing");
		rig.emit({ type: "flushed" });
		await rig.turn();
		assert.equal(rig.render().state, "idle");
		assert.equal(rig.render().transcribingBusy, false);
		assert.equal(rig.track.stopped, true);
		assert.equal(
			rig.contexts.every((context) => context.state === "closed"),
			true,
		);
		assert.deepEqual(rig.cancelled, []);
	});
}

test("edits before the first result relocate the selection and the following segment caret", async (t) => {
	const rig = createRecorder(t, { draft: "前文旧词尾文", from: 2, to: 4 });
	await rig.start();
	rig.segment();
	rig.segment();
	await rig.turn();
	rig.live.draft = "新增前缀前文旧词尾文";
	rig.live.from = rig.live.to = 0;
	await rig.respond(0, "第一句");
	assert.equal(rig.live.draft, "新增前缀前文第一句尾文");
	await rig.respond(1, "第二句");
	assert.equal(rig.live.draft, "新增前缀前文第一句 第二句尾文");
	assert.equal(rig.writes[1].target.from, "新增前缀前文第一句".length);
	assert.deepEqual(rig.notices, []);
});

test("manual edits before and after the segment anchor survive subsequent results", async (t) => {
	const rig = createRecorder(t, { draft: "前文旧词尾文", from: 2, to: 4 });
	await rig.start();
	rig.segment();
	rig.segment();
	rig.segment();
	await rig.turn();
	await rig.respond(0, "第一句");
	rig.live.draft = "用户前缀前文第一句尾文";
	rig.live.from = rig.live.to = 1;
	await rig.respond(1, "第二句");
	assert.equal(rig.live.draft, "用户前缀前文第一句 第二句尾文");
	rig.live.draft += "用户尾缀";
	await rig.respond(2, "第三句");
	assert.equal(rig.live.draft, "用户前缀前文第一句 第二句 第三句尾文用户尾缀");
	assert.deepEqual(rig.notices, []);
});

for (const phase of ["before first result", "between segments"]) {
	test(`manual edits overlapping the insertion are preserved ${phase}`, async (t) => {
		const rig = createRecorder(t, { draft: "前文旧词尾文", from: 2, to: 4 });
		await rig.start();
		rig.segment();
		rig.segment();
		await rig.turn();
		if (phase === "between segments") await rig.respond(0, "第一句");
		const edited = phase === "before first result" ? "前文用户修改尾文" : "前文第一句用户修改尾文";
		rig.live.draft = edited;
		if (phase === "before first result") await rig.respond(0, "第一句");
		await rig.respond(1, "第二句");
		assert.equal(rig.live.draft, edited);
		assert.equal(rig.writes.length, phase === "before first result" ? 0 : 1);
	});
}

for (const action of ["cancel", "switch session"]) {
	test(`${action} cancels the active IPC and ignores late results, queued segments and flush`, async (t) => {
		const rig = createRecorder(t, { draft: "前文旧词尾文", from: 2, to: 4 });
		await rig.start();
		rig.segment();
		await rig.turn();
		await rig.respond(0, "第一句");
		rig.segment();
		rig.segment();
		await rig.turn();
		const previousWorklet = rig.worklets.at(-1);
		if (action === "cancel") {
			rig.render().stop();
			rig.render().cancel();
		} else {
			rig.live.sessionId = "session-2";
			rig.live.draft = "新会话原文";
			rig.render();
		}
		const expected = rig.live.draft;
		await rig.respond(1, "迟到正文");
		rig.emit({ type: "flushed" }, previousWorklet);
		await rig.turn();
		assert.equal(rig.live.draft, expected);
		assert.equal(rig.writes.length, 1);
		assert.equal(rig.requests.length, 2, "the third queued segment must never start");
		assert.deepEqual(rig.cancelled, [rig.requests[1].input.requestId]);
		assert.equal(rig.track.stopped, true);
		assert.deepEqual(rig.notices, []);
	});
}
