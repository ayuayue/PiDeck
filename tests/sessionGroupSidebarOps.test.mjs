import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const ops = loadTsCommonJs("src/renderer/src/components/sidebar/sessionGroupOps.ts");

const plain = (value) => JSON.parse(JSON.stringify(value));

const GROUP = (overrides = {}) => ({ id: "g1", name: "G1", color: "blue", createdAt: 10, sessionIds: ["s1", "ghost"], dirs: [], ...overrides });
const PROJECT = (id, name, path) => ({ id, name, path });

test("applySessionGroupMembership：追加去重、只移除显式 id、保留失效引用", () => {
	const group = GROUP({ sessionIds: ["s1", "ghost", "s2"] });
	const next = plain(ops.applySessionGroupMembership(group, { addSessionIds: ["s3", "s3", "s1", ""], removeSessionIds: ["s2"] }));
	assert.deepEqual(next.sessionIds, ["s1", "ghost", "s3"]);
	// dirs 为空表示不限目录：新增会话不改成受限范围。
	assert.deepEqual(next.dirs, []);
	assert.equal(next.name, "G1");
	assert.equal(next.createdAt, 10);
});

test("applySessionGroupMembership：组已有目录范围时并入新会话目录，空范围保持不限", () => {
	const scoped = ops.applySessionGroupMembership(GROUP({ dirs: ["D:\\a"] }), { addSessionIds: ["s3"], addDirKeys: ["D:\\b", "D:\\a", ""] });
	assert.deepEqual(plain(scoped).dirs, ["D:\\a", "D:\\b"]);
	const unlimited = ops.applySessionGroupMembership(GROUP({ dirs: [] }), { addSessionIds: ["s3"], addDirKeys: ["D:\\b"] });
	assert.deepEqual(plain(unlimited).dirs, []);
});

test("分组名称与色标：trim/截断、色标按现有分组数量循环", () => {
	assert.equal(ops.normalizeSessionGroupName("  abc  "), "abc");
	assert.equal(ops.normalizeSessionGroupName("x".repeat(120)).length, 80);
	assert.equal(ops.nextSessionGroupColor([]), "blue");
	assert.equal(ops.nextSessionGroupColor([1, 2, 3, 4, 5, 6].map(() => ({}))), "blue");
	assert.equal(ops.nextSessionGroupColor([{}]), "green");
});

test("目录 key：本地/远端项目取路径，缺失项目退回 name/project 占位", () => {
	const local = PROJECT("p1", "Alpha", "D:\\alpha");
	const remote = { id: "p2", name: "Remote", locator: { kind: "ssh", hostId: "h", remotePath: "/srv/repo" } };
	assert.equal(ops.sessionGroupDirKeyForProject(local), "D:\\alpha");
	assert.equal(ops.sessionGroupDirKeyForProject(remote), "/srv/repo");
	assert.equal(ops.sessionGroupDirKeyForSession({ projectId: "p1" }, local), "D:\\alpha");
	assert.equal(ops.sessionGroupDirKeyForSession({ projectId: "p1" }, undefined), "project:p1");
	assert.equal(ops.sessionGroupDirKeyForSession({ projectId: "p1" }, { id: "p1", name: "Alpha" }), "name:Alpha");
});
