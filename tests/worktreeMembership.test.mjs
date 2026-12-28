// 工作区成员关系（worktree 子项目）根契约回归。
//
// 现场事故：手动加的 F:\PiDeck-nsh（实为 PiDeck 的 git worktree）在开启工作区后被收编成子项目；
// 关闭工作区时 clearWorktreeChildren 直接删掉子项目记录；重新添加同路径又 randomUUID 生成
// 新 projectId；会话归到新 id、运行中 Agent 还绑旧 id → 活动页按 projectId 过滤把活会话整行丢掉。
//
// 根契约（不再用兜底补丁）：
// 1. 关闭工作区只解绑父子关系，子项目记录与原 id 保留（降级为顶级项目）；
// 2. 收编已有目录复用原记录 / 原 id，不新建第二个项目，也不改无关项目；
// 3. 已在目标父项目下的子项目重复收编是幂等无写；
// 4. 删除父项目记录不连坐子项目：子项目解绑后继续作为独立项目存在。
import assert from "node:assert/strict";
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mkdtempSync } from "./helpers/tempDir.mjs";

const { claimWorktreeChild, detachWorktreeChildren } = loadTsCommonJs("src/main/projects/worktreeMembership.ts");

const local = (id, parentId) => ({ id, name: id, path: `/repo/${id}`, lastOpenedAt: 1, ...(parentId ? { worktreeParentId: parentId } : {}) });

test("detachWorktreeChildren 只清指定父项目的父子挂靠，保留记录与 id，不碰其他项目", () => {
	const projects = [local("parent"), local("child-a", "parent"), local("child-b", "parent"), local("other-child", "other"), { id: "builtin-chat", kind: "chat", name: "Chat", path: "/chat", lastOpenedAt: 1 }];
	const changed = detachWorktreeChildren(projects, "parent");
	assert.equal(changed, true);
	assert.deepEqual(projects.map((p) => p.id).join(","), "parent,child-a,child-b,other-child,builtin-chat", "任何记录都不能被删除");
	assert.equal(projects[1].worktreeParentId, undefined);
	assert.equal(projects[2].worktreeParentId, undefined);
	assert.equal(projects[3].worktreeParentId, "other");
	assert.equal(detachWorktreeChildren(projects, "parent"), false, "已无子项目时为无变更");
});

test("claimWorktreeChild 命中同路径已有项目：保留原 id 并就地挂到父项目下", () => {
	const existing = local("manual-id");
	const result = claimWorktreeChild(existing, "parent", { normalizedPath: "/repo/manual-id", environment: "windows" }, () => assert.fail("不应新建记录"));
	assert.equal(result.project.id, "manual-id");
	assert.equal(result.created, false);
	assert.equal(result.changed, true);
	assert.equal(existing.worktreeParentId, "parent");
	assert.equal(existing.pinned, false, "子项目跟随父项目排序分组");
	assert.equal(existing.id, "manual-id", "id 是会话/Agent 归属锚点，不可更换");
});

test("claimWorktreeChild 幂等：已挂在同一父项目且环境一致时 changed=false", () => {
	const existing = local("child", "parent");
	const before = JSON.stringify(existing);
	const result = claimWorktreeChild(existing, "parent", { normalizedPath: "/repo/child", environment: "windows" }, () => assert.fail("不应新建"));
	assert.equal(result.changed, false);
	assert.equal(JSON.stringify(existing), before, "不写任何字段，列表刷新不得造成无意义写盘");
});

test("claimWorktreeChild 新目录才新建；父项目自身不作为自己的子项目", () => {
	let created = 0;
	const fresh = claimWorktreeChild(undefined, "parent", { normalizedPath: "/repo/new", environment: "windows" }, () => {
		created += 1;
		return local("new-id", "parent");
	});
	assert.equal(created, 1);
	assert.equal(fresh.created, true);
	assert.equal(fresh.project.worktreeParentId, "parent");

	const parent = local("parent");
	const self = claimWorktreeChild(parent, "parent", { normalizedPath: "/repo/parent", environment: "windows" }, () => assert.fail("不应新建"));
	assert.equal(self.changed, false);
	assert.equal(parent.worktreeParentId, undefined);
});

async function withStore(run) {
	const userData = mkdtempSync(join(tmpdir(), "pideck-worktree-membership-"));
	try {
		const load = () =>
			loadTsCommonJs("src/main/projects/ProjectStore.ts", {
				stubs: { electron: { app: { getPath: () => userData }, dialog: {} } },
			});
		const { ProjectStore } = load();
		const store = new ProjectStore();
		await store.load();
		const addFolder = async (name, parentId, environment) => {
			const path = join(userData, name);
			await mkdir(path, { recursive: true });
			return store.addWithLocation(path, parentId, environment);
		};
		await run({ store, addFolder, userData, load });
	} finally {
		await rm(userData, { recursive: true, force: true });
	}
}

test("ProjectStore：关闭工作区保留子项目记录与原 id，重新加载仍为顶级项目", async () => {
	await withStore(async ({ store, addFolder, userData, load }) => {
		const parent = await addFolder("root");
		const child = await addFolder("wt-nsh", parent.id, "windows");
		await store.toggleWorktreeEnabled(parent.id); // 开启工作区
		await store.setPinned(child.id, true);
		assert.equal(store.get(parent.id).worktreeEnabled, true);
		assert.equal(store.get(child.id).worktreeParentId, parent.id);

		await store.toggleWorktreeEnabled(parent.id); // 关闭工作区

		const kept = store.get(child.id);
		assert.ok(kept, "关闭工作区不得删除子项目记录");
		assert.equal(kept.id, child.id, "项目 id 不变（会话归属 / 运行中 Agent 才不漂移）");
		assert.equal(kept.worktreeParentId, undefined, "解绑后回到顶级列表");
		assert.equal(store.get(parent.id).worktreeEnabled, false);
		assert.equal(
			store.listRoot().some((p) => p.id === child.id),
			true,
		);

		const reloaded = new (load().ProjectStore)();
		await reloaded.load();
		assert.equal(reloaded.get(child.id)?.id, child.id);
		assert.equal(reloaded.get(child.id)?.worktreeParentId, undefined);
		const saved = JSON.parse(await readFile(join(userData, "projects.json"), "utf8"));
		assert.equal(
			saved.projects.some((p) => p.id === child.id && p.worktreeParentId === undefined),
			true,
		);
	});
});

test("ProjectStore：ensureWorktreeChild 复用同路径手动项目（不换 id），重复调用不写盘", async () => {
	await withStore(async ({ store, addFolder, userData }) => {
		const parent = await addFolder("root");
		const manual = await addFolder("wt-nsh");
		const manualPath = join(userData, "wt-nsh");

		const claimed = await store.ensureWorktreeChild(manualPath, parent.id, "windows");
		assert.equal(claimed.id, manual.id, "必须复用手动项目原记录，不能新建第二个项目");
		assert.equal(store.list().filter((p) => p.path === manualPath).length, 1);
		assert.equal(store.get(manual.id)?.worktreeParentId, parent.id);

		const revBefore = JSON.parse(await readFile(join(userData, "projects.json"), "utf8")).revision;
		const again = await store.ensureWorktreeChild(manualPath, parent.id, "windows");
		assert.equal(again.id, manual.id);
		const revAfter = JSON.parse(await readFile(join(userData, "projects.json"), "utf8")).revision;
		assert.equal(revAfter, revBefore, "幂等收编不得推进 revision / 制造写盘");
	});
});

test("ProjectStore.remove：删父项目只解绑子项目，子记录 / 原 id 保留为独立项目", async () => {
	await withStore(async ({ store, addFolder }) => {
		const parent = await addFolder("root");
		const child = await addFolder("wt-nsh", parent.id, "windows");

		await store.remove(parent.id);

		assert.equal(store.get(parent.id), undefined);
		const kept = store.get(child.id);
		assert.ok(kept, "父项目被删后，worktree 子项目记录必须保留");
		assert.equal(kept.worktreeParentId, undefined);
		assert.equal(
			store.listRoot().some((p) => p.id === child.id),
			true,
			"子项目成为顶级项目继续可见",
		);
	});
});
