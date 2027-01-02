import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

import { createStore } from "jotai/vanilla";
const atoms = loadTsCommonJs("src/renderer/src/atoms/session-timeline-atoms.ts");
function mount(store, session = "a", branch = "main") {
	const host = quickMessageHookHost();
	let writes = 0;
	const { useTimelineDisclosure } = loadTsCommonJs("src/renderer/src/components/session/timeline/useTimelineDisclosure.ts", {
		stubs: {
			react: host.react,
			"../../../atoms/session-timeline-atoms": atoms,
			jotai: {
				useAtomValue: (atom) => store.get(atom),
				useAtom: (atom) => [
					store.get(atom),
					(value) => {
						writes++;
						store.set(atom, value);
					},
				],
			},
		},
	});
	const render = () => host.render(() => useTimelineDisclosure(session, JSON.stringify([session, branch])));
	return { open: () => render().setManual(new Set(["step"])), visible: () => render().manual.has("step"), motion: (active) => render().setSubmissionAnimating(active), tick: () => store.set(atoms.bumpNewTurnCollapseTickAtom, session), unmount: () => host.unmount(), writes: () => writes };
}
test("置顶动画进行中收到新一轮信号：先不收起，动画结束后只收一次", () => {
	const store = createStore(),
		h = mount(store);
	h.open();
	h.motion(true);
	h.tick();
	assert.ok(h.visible());
	assert.ok(h.visible());
	assert.equal(h.writes(), 1);
	h.motion(false);
	h.visible();
	assert.equal(h.visible(), false);
	assert.equal(h.writes(), 2);
	h.open();
	h.motion(true);
	h.motion(false);
	assert.ok(h.visible());
	assert.equal(h.writes(), 3);
	h.unmount();
});
test("没有置顶动画时新一轮信号立即收起；重挂保留，跨分支和会话不串", () => {
	const store = createStore(),
		h = mount(store);
	h.open();
	h.unmount();
	const other = mount(store, "b"),
		fork = mount(store, "a", "fork");
	assert.ok(!other.visible());
	assert.ok(!fork.visible());
	other.open();
	other.tick();
	other.visible();
	assert.ok(!other.visible());
	const back = mount(store);
	assert.ok(back.visible());
	back.tick();
	back.visible();
	assert.ok(!back.visible());
	back.open();
	assert.ok(back.visible());
	back.unmount();
	other.unmount();
	fork.unmount();
	store.set(atoms.removeSessionTimelineReadingAtom, "a");
	const fresh = mount(store);
	assert.ok(!fresh.visible());
	fresh.unmount();
});
