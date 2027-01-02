import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "../helpers/loadTsCommonJs.mjs";
function harness() {
	const replies = [];
	let now = 0,
		timer,
		enqueue,
		slots = [],
		index = 0;
	const hook = loadTsCommonJs("src/renderer/src/components/overlays/CuaApprovalDialog.tsx", {
		stubs: {
			react: {
				useCallback: (f) => f,
				useEffect: (f) => f(),
				useState(v) {
					let i = index++;
					if (!(i in slots)) slots[i] = v;
					return [slots[i], (x) => (slots[i] = typeof x === "function" ? x(slots[i]) : x)];
				},
			},
			"../../i18n": {},
			"lucide-react": {},
			"../ui-shadcn/button": {},
			"../ui-shadcn/approval-card": {},
			"react/jsx-runtime": {},
		},
		globals: {
			Date: class extends Date {
				static now() {
					return now;
				}
			},
			setTimeout: (f) => (timer = f),
			window: { piDesktop: { cua: { onApprovalRequest: (f) => (enqueue = f), sendApprovalResponse: () => new Promise((ok) => replies.push(ok)) } } },
		},
	});
	function render() {
		index = 0;
		return hook.useCuaApproval();
	}
	render();
	enqueue({ requestId: "A", timestampMs: 0 });
	enqueue({ requestId: "B", timestampMs: 10000 });
	now = 29990;
	const first = render();
	return {
		first,
		render,
		expire() {
			now = 30251;
			timer();
		},
		finish() {
			replies.shift()();
		},
	};
}
for (const late of [false, true])
	test("approval response keeps the next request, expiry before response = " + late, async () => {
		const q = harness(),
			response = q.first.respond(false);
		if (late) q.expire();
		q.finish();
		await response;
		assert.equal(q.render().request?.requestId, "B");
	});
test("closing an expired dialog cannot drop the next approval", () => {
	const q = harness();
	q.expire();
	q.first.cancel();
	assert.equal(q.render().request?.requestId, "B");
});
test("an expired response cannot release the next in-flight approval", async () => {
	const q = harness();
	const a = q.first.respond(false);
	q.expire();
	assert.equal(q.render().responding, false);
	const b = q.render().respond(true);
	q.finish();
	await a;
	assert.equal(q.render().responding, true);
	assert.equal(q.render().request.requestId, "B");
	q.finish();
	await b;
	assert.equal(q.render().pendingCount, 0);
});
