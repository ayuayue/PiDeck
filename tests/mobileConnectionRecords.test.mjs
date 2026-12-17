import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { parseConnections, serializeConnections, upsertConnection, MAX_SAVED_CONNECTIONS } = loadTsCommonJs("src/renderer/src/mobile/connectionRecords.ts");

test("saved connections keep the newest use and drop duplicates", () => {
	const first = upsertConnection([], { origin: "https://one.example", label: "Desk", lastUsedAt: 1 });
	const second = upsertConnection(first, { origin: "https://two.example", label: "", lastUsedAt: 2 });
	const again = upsertConnection(second, { origin: "https://one.example", label: "Desk", lastUsedAt: 3 });
	assert.equal(again.map((row) => row.origin).join(","), "https://one.example,https://two.example");
	assert.equal(again[1].label, "two.example");
	assert.equal(parseConnections("not-json").length, 0);
	assert.equal(parseConnections(serializeConnections(again)).length, 2);
});

test("saved connections cap at the newest records", () => {
	let records = [];
	for (let index = 0; index < MAX_SAVED_CONNECTIONS + 3; index += 1) {
		records = upsertConnection(records, { origin: `https://desk-${index}.example`, label: `Desk ${index}`, lastUsedAt: index });
	}
	assert.equal(records.length, MAX_SAVED_CONNECTIONS);
	assert.equal(records[0].origin, `https://desk-${MAX_SAVED_CONNECTIONS + 2}.example`);
});
