import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

function directory(projectId, { legacy = false } = {}) {
	return { name: "src", relativePath: "src", path: "/shared/src", type: "directory", children: null, ...(legacy ? {} : { target: { projectId, relativePath: "src" } }) };
}

function child(projectId, name = "app.ts") {
	return { name, relativePath: `src/${name}`, type: "file", target: { projectId, relativePath: `src/${name}` } };
}

/** 仅替换 IPC 和 React 宿主，运行真实触发识别、目录解析、合并与生产 hook。 */
function createDrilldown({ legacy = false } = {}) {
	const host = quickMessageHookHost();
	const requests = [];
	let files = [directory("project-a", { legacy })];
	let writes = 0;
	const options = {
		sessionId: "session-a",
		effectiveProjectId: "project-a",
		draft: "@src/",
		cursor: 5,
		validSessionRefs: new Set(),
		setFiles(update) {
			writes++;
			files = typeof update === "function" ? update(files) : update;
		},
	};
	const load = createTsSandbox({
		stubs: {
			react: host.react,
			"../../../desktopApi": {
				desktopApi: {
					files: {
						list(target, listOptions) {
							return new Promise((resolve, reject) => requests.push({ target, options: listOptions, resolve, reject }));
						},
					},
				},
			},
		},
	});
	const { useComposerDirectoryDrilldown } = load("src/renderer/src/hooks/session/composer/useComposerDirectoryDrilldown.ts");
	function render(patch = {}) {
		Object.assign(options, patch);
		if (patch.draft !== undefined && patch.cursor === undefined) options.cursor = patch.draft.length;
		host.render(() => useComposerDirectoryDrilldown({ ...options, files }));
	}
	return {
		requests,
		render,
		get files() {
			return files;
		},
		get writes() {
			return writes;
		},
		setFiles(next) {
			files = next;
		},
		unmount: () => host.unmount(),
	};
}

// 排空 then/catch/finally；不依赖真实计时器或实际 IPC。
async function settle() {
	for (let i = 0; i < 8; i++) await Promise.resolve();
}

test("control: @src/ loads children once through the project file target", async () => {
	const app = createDrilldown();
	app.render();
	assert.equal(app.requests.length, 1);
	assert.deepEqual(JSON.parse(JSON.stringify(app.requests[0].target)), { projectId: "project-a", relativePath: "src" });
	assert.deepEqual(JSON.parse(JSON.stringify(app.requests[0].options)), { maxDepth: 0, skipGeneratedDirs: true });
	app.requests[0].resolve([child("project-a")]);
	await settle();
	assert.equal(app.files[0].children[0].relativePath, "src/app.ts");
	app.render({ draft: "@src/ap" });
	assert.equal(app.requests.length, 1);
	app.unmount();
});

test("typing and changing cursor/session refs while loading retains the valid response and deduplicates", async () => {
	const app = createDrilldown();
	app.render();
	app.render({ draft: "@src/a" });
	app.setFiles(app.files.map((node) => ({ ...node })));
	app.render({ cursor: 5, validSessionRefs: new Set(["another session"]) });
	app.render({ cursor: 6 });
	assert.equal(app.requests.length, 1);
	app.requests[0].resolve([child("project-a")]);
	await settle();
	assert.equal(app.files[0].children?.[0]?.relativePath, "src/app.ts");
	assert.equal(app.writes, 1);
	app.unmount();
});

test("project A→B→A rejects late children and late cleanup cannot release the new same-path request", async () => {
	const app = createDrilldown({ legacy: true });
	app.render();
	app.setFiles([directory("project-b", { legacy: true })]);
	app.render({ effectiveProjectId: "project-b" });
	app.setFiles([directory("project-a", { legacy: true })]);
	app.render({ effectiveProjectId: "project-a" });
	assert.equal(app.requests.length, 3);
	app.requests[0].resolve([child("project-a", "stale-a.ts")]);
	app.requests[1].resolve([child("project-b", "stale-b.ts")]);
	await settle();
	assert.equal(app.files[0].children, null);
	assert.equal(app.writes, 0);
	app.render({ draft: "@src/a" });
	assert.equal(app.requests.length, 3, "old finally must not clear the new generation's in-flight key");
	app.requests[2].resolve([child("project-a", "fresh-a.ts")]);
	await settle();
	assert.equal(app.files[0].children?.[0]?.name, "fresh-a.ts");
	app.unmount();
});

test("same-project session switch rejects the old session's response and keeps the new request", async () => {
	const app = createDrilldown();
	app.render();
	app.render({ sessionId: "session-b" });
	assert.equal(app.requests.length, 2);
	app.requests[0].resolve([child("project-a", "old-session.ts")]);
	await settle();
	assert.equal(app.files[0].children, null);
	app.requests[1].resolve([child("project-a", "new-session.ts")]);
	await settle();
	assert.equal(app.files[0].children?.[0]?.name, "new-session.ts");
	app.unmount();
});

test("failed listing preserves the tree and retries on subsequent input", async () => {
	const app = createDrilldown();
	app.render();
	app.requests[0].reject(new Error("directory denied"));
	await settle();
	assert.equal(app.files[0].children, null);
	assert.equal(app.writes, 0);
	app.render({ draft: "@src/a" });
	assert.equal(app.requests.length, 2);
	app.requests[1].resolve([child("project-a")]);
	await settle();
	assert.equal(app.files[0].children[0].name, "app.ts");
	app.unmount();
});

test("unmount prevents late responses from updating the tree", async () => {
	const app = createDrilldown();
	app.render();
	app.unmount();
	app.requests[0].resolve([child("project-a")]);
	await settle();
	assert.equal(app.writes, 0);
	assert.equal(app.files[0].children, null);
});

test("project switch waits for current-project nodes before drilling the retained old tree", async () => {
	const app = createDrilldown();
	app.render();
	app.render({ effectiveProjectId: "project-b" });
	assert.equal(app.requests.length, 1, "retained project-a targets must not be listed for project-b");
	app.requests[0].resolve([child("project-a", "stale.ts")]);
	await settle();
	assert.equal(app.writes, 0);
	app.setFiles([directory("project-b")]);
	app.render();
	assert.equal(app.requests.length, 2);
	app.requests[1].resolve([child("project-b", "fresh.ts")]);
	await settle();
	assert.equal(app.files[0].children[0].target.projectId, "project-b");
	app.unmount();
});

test("pasted deep paths continue drilling after each children merge", async () => {
	const app = createDrilldown();
	app.render({ draft: "@src/deep/app" });
	app.requests[0].resolve([{ name: "deep", relativePath: "src/deep", type: "directory", target: { projectId: "project-a", relativePath: "src/deep" } }]);
	await settle();
	app.render();
	assert.equal(app.requests.length, 2);
	assert.equal(app.requests[1].target.relativePath, "src/deep");
	app.requests[1].resolve([{ ...child("project-a"), relativePath: "src/deep/app.ts", target: { projectId: "project-a", relativePath: "src/deep/app.ts" } }]);
	await settle();
	assert.equal(app.files[0].children[0].children[0].relativePath, "src/deep/app.ts");
	app.unmount();
});

test("queued state updater checks its scope again when React applies it after a project switch", async () => {
	const app = createDrilldown({ legacy: true });
	const queued = [];
	app.render({ setFiles: (update) => queued.push(update) });
	app.requests[0].resolve([child("project-a", "stale.ts")]);
	await settle();
	assert.equal(queued.length, 1);
	app.setFiles([directory("project-b", { legacy: true })]);
	app.render({ effectiveProjectId: "project-b" });
	const newTree = app.files;
	assert.equal(queued[0](newTree), newTree);
	app.unmount();
});

test("legacy paths retain their directory listing options", async () => {
	const app = createDrilldown({ legacy: true });
	app.render();
	assert.equal(app.requests[0].target, "project-a");
	assert.deepEqual(JSON.parse(JSON.stringify(app.requests[0].options)), { maxDepth: 0, directory: "/shared/src", skipGeneratedDirs: true });
	app.requests[0].resolve([]);
	await settle();
	assert.equal(app.files[0].children.length, 0);
	app.render({ draft: "@src/a" });
	assert.equal(app.requests.length, 1, "empty directories count as loaded");
	app.unmount();
});
