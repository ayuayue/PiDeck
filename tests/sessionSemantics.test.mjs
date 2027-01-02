import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs as load } from "./helpers/loadTsCommonJs.mjs";
const { groupToolMessages } = load("src/renderer/src/components/app/appUtils/groupMessages.ts");
const { collectRunFileChanges } = load("src/renderer/src/components/session/TimelineFormat.ts");
const { splitLiveOverlap, visibleHistory, messageEntryKey } = load("src/renderer/src/atoms/historySeam.ts");
const { chatMessagesToUiMessages: ui } = load("src/renderer/src/web/webApi.ts");
const { groupTimelineEntries } = load("src/renderer/src/web/webTimelineGrouping.ts");
const { prependHistory, webKey } = load("src/renderer/src/web/webHistoryLoad.ts");
const row = (entryId, stopReason) => ({ role: "assistant", id: "alias", text: "same", timestamp: 1, meta: { entryId }, stopReason });
test("replay: disk extends past the live window, including a repeated page after reconnect", () => {
	const live = [row("live", "stop")];
	const page = [row("before"), { ...row("live"), id: "disk" }, row("after", "stop"), row("after", "stop")];
	let web = ui(live),
		desktop = live;
	for (let i = 0; i < 2; i++) {
		desktop = visibleHistory(splitLiveOverlap(page, desktop), desktop);
		web = prependHistory(ui(page), web);
		for (const keys of [Array.from(desktop, messageEntryKey), Array.from(web, webKey)]) assert.deepEqual(keys, ["e:before", "e:live", "e:after"]);
		assert.equal(web[1].metadata.stopReason, "stop");
	}
});
test("replay: a nested edit after stop belongs to the finished answer, even when the next turn reuses the call ID", () => {
	const edit = (id, path) => ({ ...row(id), role: "tool", text: "edit", meta: { entryId: id, toolName: "edit", toolCallId: "call", status: "completed", args: { filePath: path, oldText: "a", newText: "b" } } });
	const nested = edit("nested", "inner.ts");
	nested.meta.ptcNested = true;
	nested.meta.ptcParentCallId = "call";
	const events = [edit("first", "first.ts"), row("done", "stop"), nested, edit("next", "next.ts"), row("end", "stop")];
	const runs = groupToolMessages(events).filter((r) => r.kind === "agent-run");
	const turns = groupTimelineEntries(ui(events)).map((e) => e.turn);
	assert.deepEqual(
		Array.from(runs, (r) => Array.from(collectRunFileChanges(r), (f) => f.path)),
		[["first.ts", "inner.ts"], ["next.ts"]],
	);
	assert.deepEqual(
		Array.from(turns, (t) => Array.from(t.entryAliases)),
		[
			["first", "done", "nested"],
			["next", "end"],
		],
	);
	assert.deepEqual(
		Array.from(turns, (t) => t.finalText),
		["same", "same"],
	);
});

test("replay: explicit completion, prompt boundaries and reused display IDs", () => {
	let cases = 0;
	for (const reason of ["stop", "toolUse", "pending", undefined])
		for (const user of [false, true])
			for (const equal of [false, true])
				for (const count of [1, 2, 4])
					for (const alias of [false, true]) {
						const m = [];
						const put = (role, text, stopReason) => {
							const n = m.length;
							m.push({ agentId: "sim", role, text, stopReason, id: alias ? "shared" : "display" + n, meta: { entryId: "e" + n }, timestamp: 1000 + n });
						};
						put("user", "Q");
						for (let i = 0; i < count; i++) put("assistant", equal ? "same" : "A" + i, i === count - 1 ? reason : "toolUse");
						if (user) put("user", "Q2");
						put("assistant", equal ? "same" : "B", "stop");
						const desktop = groupToolMessages(m).filter((r) => r.kind === "agent-run");
						const web = groupTimelineEntries(ui(m))
							.filter((r) => r.kind === "turn")
							.map((e) => e.turn);
						const expected = user || reason === "stop" ? 2 : 1;
						assert.equal(desktop.length, expected);
						assert.equal(web.length, expected);
						assert.equal(web.at(-1).finalText, equal ? "same" : "B");
						assert.equal(new Set(web.map((r) => r.historyKey)).size, expected);
						cases++;
					}
	assert.equal(cases, 96);
});
