import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const approval = loadTsCommonJs("src/main/web/mobilePairingApproval.ts");
const { mobilePairingIpc } = loadTsCommonJs("src/shared/mobilePairingIpc.ts");

function fakeWindow() {
	const sent = [];
	return {
		sent,
		isDestroyed: () => false,
		isMinimized: () => false,
		restore() {},
		show() {},
		focus() {},
		webContents: {
			isLoading: () => false,
			once() {},
			send(channel, payload) {
				sent.push({ channel, payload });
			},
		},
	};
}

test("pairing approval pushes a request and resolves only an explicit allow", async () => {
	const window = fakeWindow();
	approval.installMobilePairingApprovalWindow(() => window);
	const controller = new AbortController();
	const pending = approval.approveMobilePairing("Pixel 8", controller.signal);
	assert.equal(window.sent.length, 1);
	assert.equal(window.sent[0].channel, mobilePairingIpc.approval);
	assert.equal(window.sent[0].payload.deviceName, "Pixel 8");
	assert.equal(approval.answerMobilePairingApproval("other", "allow"), false);
	assert.equal(approval.answerMobilePairingApproval(window.sent[0].payload.requestId, "allow"), true);
	assert.equal(await pending, true);
	assert.equal(approval.currentMobilePairingApproval(), null);
});

test("pairing approval denies when there is no window or the request is aborted", async () => {
	approval.installMobilePairingApprovalWindow(() => null);
	assert.equal(await approval.approveMobilePairing("Pixel", new AbortController().signal), false);

	const window = fakeWindow();
	approval.installMobilePairingApprovalWindow(() => window);
	const controller = new AbortController();
	const pending = approval.approveMobilePairing("Pixel", controller.signal);
	controller.abort();
	assert.equal(await pending, false);
	assert.equal(window.sent.at(-1).channel, mobilePairingIpc.dismiss);
	assert.equal(approval.currentMobilePairingApproval(), null);
});
