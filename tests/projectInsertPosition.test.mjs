import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mkdtempSync } from "./helpers/tempDir.mjs";

/**
 * 新建项目位置（settings.newProjectPosition）：默认追加到末尾（历史行为），
 * 选「顶部」时用既有的 reorder() 把刚加的项目排到最前，其余项目相对顺序不变。
 *
 * 用真实 ProjectStore 跑，因为落位依赖 sortOrder + list() 排序 + reorder() 三者的配合；
 * 用假 store 只能验「调没调 reorder」，验不到真的排到最前。
 */

const { placeNewProject, readNewProjectPosition } = loadTsCommonJs("src/main/projects/newProjectPlacement.ts");

const rootsOf = (projects) =>
	projects
		.filter((project) => project.kind !== "chat" && !project.worktreeParentId)
		.map((project) => project.name)
		.join(",");

async function withStore(run) {
	const userData = mkdtempSync(join(tmpdir(), "pideck-project-insert-"));
	try {
		const { ProjectStore } = loadTsCommonJs("src/main/projects/ProjectStore.ts", { stubs: { electron: { app: { getPath: () => userData }, dialog: {} } } });
		const store = new ProjectStore(() => "Choose project folder");
		await store.load();
		const addFolder = async (name) => {
			const path = join(userData, name);
			await mkdir(path, { recursive: true });
			return store.addWithLocation(path);
		};
		await run({ store, addFolder, userData });
	} finally {
		await rm(userData, { recursive: true, force: true });
	}
}

it("设置读取：只有明确的 top 才算顶部，缺字段/脏值一律底部", () => {
	assert.equal(readNewProjectPosition(undefined), "bottom");
	assert.equal(readNewProjectPosition({}), "bottom");
	assert.equal(readNewProjectPosition({ newProjectPosition: "bottom" }), "bottom");
	assert.equal(readNewProjectPosition({ newProjectPosition: "top" }), "top");
	// IPC / 手改 settings.json 送来的脏值不能被当成顶部
	assert.equal(readNewProjectPosition({ newProjectPosition: "middle" }), "bottom");
});

it("默认（底部）：placeNewProject 不动顺序，新项目仍在末尾", async () => {
	await withStore(async ({ store, addFolder }) => {
		await addFolder("alpha");
		const beta = await placeNewProject(store, await addFolder("beta"), { newProjectPosition: "bottom" });
		assert.equal(beta.name, "beta");
		assert.equal(rootsOf(store.list()), "alpha,beta");
	});
});

it("顶部：新项目排到最前，已有项目相对顺序不变", async () => {
	await withStore(async ({ store, addFolder }) => {
		await addFolder("alpha");
		await addFolder("beta");
		await placeNewProject(store, await addFolder("gamma"), { newProjectPosition: "top" });
		assert.equal(rootsOf(store.list()), "gamma,alpha,beta");
	});
});

it("顶部：连续添加时最新加的排最前", async () => {
	await withStore(async ({ store, addFolder }) => {
		await placeNewProject(store, await addFolder("alpha"), { newProjectPosition: "top" });
		await placeNewProject(store, await addFolder("beta"), { newProjectPosition: "top" });
		await placeNewProject(store, await addFolder("gamma"), { newProjectPosition: "top" });
		assert.equal(rootsOf(store.list()), "gamma,beta,alpha");
	});
});

it("顶部：落位写入 sortOrder，重启（重新 load）后顺序不变", async () => {
	await withStore(async ({ store, addFolder, userData }) => {
		await addFolder("alpha");
		await addFolder("beta");
		await placeNewProject(store, await addFolder("gamma"), { newProjectPosition: "top" });

		const { ProjectStore } = loadTsCommonJs("src/main/projects/ProjectStore.ts", { stubs: { electron: { app: { getPath: () => userData }, dialog: {} } } });
		const reloaded = new ProjectStore(() => "Choose project folder");
		await reloaded.load();
		assert.equal(rootsOf(reloaded.list()), "gamma,alpha,beta");
	});
});

it("顶部：项目为空时不重排（首个项目无需 reorder）", async () => {
	await withStore(async ({ store, addFolder }) => {
		let reorderCalls = 0;
		const spy = {
			list: () => store.list(),
			reorder: async (ids) => {
				reorderCalls += 1;
				return store.reorder(ids);
			},
		};
		await placeNewProject(spy, await addFolder("alpha"), { newProjectPosition: "top" });
		assert.equal(reorderCalls, 0);
	});
});

it("null 项目（用户取消选择框）原样返回，不触发 reorder", async () => {
	await withStore(async ({ store }) => {
		assert.equal(await placeNewProject(store, null, { newProjectPosition: "top" }), null);
	});
});

it("落位被拒（另一个实例持锁 → PROJECT_STORE_BUSY）时，已提交的新增仍算成功", async () => {
	await withStore(async ({ store, addFolder, userData }) => {
		await addFolder("alpha");
		const beta = await addFolder("beta");
		// 另一个实例持有项目库锁（自 pid 视为 live）：reorder 会以 PROJECT_STORE_BUSY 拒绝。
		// 此时 add() 已经落盘，落位失败只能降级成「排在末尾」，不能把新增报成失败。
		await writeFile(join(userData, "projects.json.lock"), JSON.stringify({ pid: process.pid, bootId: "test", startedAt: new Date().toISOString() }));
		const returned = await placeNewProject(store, beta, { newProjectPosition: "top" });
		assert.equal(returned?.id, beta.id, "已提交的新增必须仍然向调用方返回项目");
		// 项目确实在库里；失败的只是排序，所以顺序退回默认（追加到末尾）。
		assert.equal(rootsOf(store.list()), "alpha,beta");
	});
});

it("落位失败保持可观测：只记日志，不让异常冒到调用方", () => {
	const source = readFileSync("src/main/projects/newProjectPlacement.ts", "utf8");
	assert.match(source, /\} catch \(error\) \{/);
	assert.match(source, /getAppLogger\(\)\?\.error\("project-placement"/);
});

it("工作树子项目仍按插入序，不会被提到根列表最前", async () => {
	await withStore(async ({ store, addFolder, userData }) => {
		const parent = await addFolder("root");
		const childPath = join(userData, "root-wt");
		await mkdir(childPath, { recursive: true });
		const worktree = await store.addWithLocation(childPath, parent.id);
		assert.equal(worktree.worktreeParentId, parent.id);
		assert.equal(rootsOf(store.list()), "root");
	});
});

it("设置：默认底部、只接受 top/bottom，脏值不覆盖已保存值", async () => {
	const userData = mkdtempSync(join(tmpdir(), "pideck-project-insert-settings-"));
	const home = mkdtempSync(join(tmpdir(), "pideck-project-insert-home-"));
	await writeFile(join(userData, "settings.json"), JSON.stringify({ installationType: "installed", chatContentWidthPct: 80 }));
	const { SettingsStore } = loadTsCommonJs("src/main/settings/SettingsStore.ts", {
		stubs: {
			electron: {
				app: { getPath: (key) => (key === "userData" ? userData : key === "home" ? home : tmpdir()) },
				BrowserWindow: class {},
				Menu: { setApplicationMenu: () => undefined },
			},
			"../logging/sharedLogger": { getAppLogger: () => undefined },
			"../git/gitExecutable": { setConfiguredGitPath: () => undefined },
		},
	});
	const store = new SettingsStore();
	await store.load();
	assert.equal(store.get().newProjectPosition, "bottom");
	assert.equal((await store.update({ newProjectPosition: "top" })).newProjectPosition, "top");
	assert.equal((await store.update({ newProjectPosition: "middle" })).newProjectPosition, "top");
	assert.equal((await store.update({ newProjectPosition: 1 })).newProjectPosition, "top");
	const reloaded = new SettingsStore();
	await reloaded.load();
	assert.equal(reloaded.get().newProjectPosition, "top");
	await rm(userData, { recursive: true, force: true });
});
