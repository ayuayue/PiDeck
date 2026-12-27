import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function loadProjectStore(userData) {
	return loadTsCommonJs("src/main/projects/ProjectStore.ts", {
		stubs: { electron: { app: { getPath: () => userData }, dialog: {} } },
	});
}

async function withStore(projects, run) {
	const userData = join(tmpdir(), `pideck-project-sediment-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	await mkdir(userData, { recursive: true });
	try {
		await writeFile(join(userData, "projects.json"), JSON.stringify([{ id: "builtin-chat", name: "Chat", path: join(userData, "chat"), kind: "chat", pinned: true, sortOrder: -1, lastOpenedAt: 1 }, ...projects]), "utf8");
		const { ProjectStore } = loadProjectStore(userData);
		const store = new ProjectStore();
		await store.load();
		await run(store, userData);
	} finally {
		await rm(userData, { recursive: true, force: true });
	}
}

const seed = [
	{ id: "a", name: "a", path: "C:/a", lastOpenedAt: 3, sortOrder: 0 },
	{ id: "b", name: "b", path: "C:/b", lastOpenedAt: 2, sortOrder: 1 },
];

test("setSkillSedimentAuto persists tri-state override and null restores inherit", async () => {
	await withStore(seed, async (store, userData) => {
		await store.setSkillSedimentAuto("a", true);
		await store.setSkillSedimentAuto("b", false);
		assert.equal(store.get("a").skillSedimentAuto, true);
		assert.equal(store.get("b").skillSedimentAuto, false);

		const { ProjectStore } = loadProjectStore(userData);
		const reloaded = new ProjectStore();
		await reloaded.load();
		assert.equal(reloaded.get("a").skillSedimentAuto, true);
		assert.equal(reloaded.get("b").skillSedimentAuto, false);

		await reloaded.setSkillSedimentAuto("a", null);
		assert.equal(Object.hasOwn(reloaded.get("a"), "skillSedimentAuto"), false);
		assert.equal(reloaded.get("b").skillSedimentAuto, false);
	});
});

test("setSkillSedimentAuto rejects unknown project ids and allows chat project", async () => {
	await withStore(seed, async (store) => {
		await assert.rejects(() => store.setSkillSedimentAuto("missing", true), /Project not found/);
		await store.setSkillSedimentAuto("builtin-chat", false);
		assert.equal(store.get("builtin-chat").skillSedimentAuto, false);
	});
});
