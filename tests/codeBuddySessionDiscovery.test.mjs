import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { listCodeBuddySessionHeaders } = loadTsCommonJs("src/main/acp/codeBuddySessionDiscovery.ts");
const { getFamilyProjectDir } = loadTsCommonJs("src/main/sessions/codebuddyFamilySessionSource.ts");
const { isAcpCwdInsideProject } = loadTsCommonJs("src/main/acp/AcpSessionDiscovery.ts", { stubs: { "./AcpProcessHost": {} } });
const project = "/work/repo";
const acceptsCwd = (cwd) => isAcpCwdInsideProject(project, cwd);
const plain = (value) => JSON.parse(JSON.stringify(value));

async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), "pideck-codebuddy-meta-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const file = async (id, cwd, options = {}) => {
		const directory = options.directory ?? getFamilyProjectDir(root, cwd);
		await mkdir(directory, { recursive: true });
		const header = { type: "session-meta", sessionId: options.metaId ?? id, timestamp: 1700000000000 };
		const envelope = { type: "message", sessionId: id, cwd, isSidechain: options.sidechain, message: { content: "must not become a discovery preview" } };
		await writeFile(join(directory, `${id}.jsonl`), `${JSON.stringify(header)}\n${JSON.stringify(envelope)}\n${options.tail ?? ""}`);
	};
	return { root, file };
}

test("CodeBuddy metadata finds root and descendant histories, rejecting slug collisions and mismatched IDs", async (t) => {
	const { root, file } = await fixture(t);
	await file("root-id", project, { tail: "x".repeat(1024 * 1024) });
	await file("child-id", `${project}/sub`);
	await file("sibling", `${project}-other`);
	await file("id-mismatch", project, { metaId: "another-id" });
	await file("wrong-slug", project, { directory: getFamilyProjectDir(root, `${project}/elsewhere`) });
	await file("internal-agent", project, { sidechain: true });
	const found = plain(await listCodeBuddySessionHeaders(root, project, acceptsCwd));
	assert.deepEqual(found.map(({ sessionId }) => sessionId).sort(), ["child-id", "root-id"]);
	assert.ok(found.every((entry) => entry.createdAt === 1700000000000 && entry.updatedAt > 0));
	assert.ok(found.every((entry) => !Object.hasOwn(entry, "preview") && !Object.hasOwn(entry, "messages")));
});

test("CodeBuddy Windows verbatim cwd metadata matches canonical directory slugs without admitting siblings", async (t) => {
	const { root, file } = await fixture(t);
	for (const [canonical, verbatim] of [
		["C:/Work/Repo", "\\\\?\\C:\\Work\\Repo"],
		["//server/share/Repo", "\\\\?\\UNC\\server\\share\\Repo"],
	]) {
		await file("verbatim", verbatim, { directory: getFamilyProjectDir(root, canonical) });
		await file("sibling", `${canonical}-other`);
		const accept = (cwd) => isAcpCwdInsideProject(canonical, cwd);
		for (const projectPath of [canonical, verbatim]) {
			const found = await listCodeBuddySessionHeaders(root, projectPath, accept);
			assert.deepEqual(
				Array.from(found, ({ sessionId }) => sessionId),
				["verbatim"],
			);
		}
	}
});

test("CodeBuddy metadata skips incomplete or malformed envelopes and honours cancellation", async (t) => {
	const { root, file } = await fixture(t);
	await file("valid", project);
	const dir = getFamilyProjectDir(root, project);
	await writeFile(join(dir, "bad.jsonl"), 'null\n{"type":"message","sessionId":"bad","cwd":"/work/repo"}\n');
	await writeFile(join(dir, "partial.jsonl"), '{"type":"session-meta","sessionId":"partial"}\n{"cwd":"/work/repo"');
	assert.deepEqual(
		Array.from(await listCodeBuddySessionHeaders(root, project, acceptsCwd), ({ sessionId }) => sessionId),
		["valid"],
	);
	const controller = new AbortController();
	controller.abort(new Error("scan cancelled"));
	await assert.rejects(listCodeBuddySessionHeaders(root, project, acceptsCwd, controller.signal), /scan cancelled/);
	assert.deepEqual(Array.from(await listCodeBuddySessionHeaders(join(root, "missing"), project, acceptsCwd)), []);
});

test("CodeBuddy discovery reads explicit titles from bounded head/tail metadata, never message text", async (t) => {
	const { root, file } = await fixture(t);
	await file("head-title", project, { tail: `${JSON.stringify({ type: "ai-title", aiTitle: "  排查构建失败  " })}\n` });
	await file("tail-title", project, { tail: `${JSON.stringify({ type: "ai-title", aiTitle: "旧标题" })}\n${"x".repeat(256 * 1024)}\n${JSON.stringify({ type: "ai-title", aiTitle: "尾部新标题" })}\n{"type":"ai-title","aiTitle":` });
	await file("untitled", project);
	await file("foreign-title", project, { tail: `${JSON.stringify({ type: "ai-title", sessionId: "other", aiTitle: "其他会话" })}\n` });
	const found = plain(await listCodeBuddySessionHeaders(root, project, acceptsCwd));
	assert.equal(found.find((entry) => entry.sessionId === "head-title").title, "排查构建失败");
	assert.equal(found.find((entry) => entry.sessionId === "tail-title").title, "尾部新标题");
	assert.equal(found.find((entry) => entry.sessionId === "untitled").title, undefined);
	assert.equal(found.find((entry) => entry.sessionId === "foreign-title").title, undefined);
});

test("CodeBuddy metadata discards an incomplete directory scan at its budget", async () => {
	const { listCodeBuddySessionHeaders: limited } = loadTsCommonJs("src/main/acp/codeBuddySessionDiscovery.ts", {
		stubs: {
			"node:fs/promises": {
				async *opendir() {
					for (let index = 0; index < 4097; index += 1) yield { name: `other-${index}`, isDirectory: () => false };
				},
			},
		},
	});
	await assert.rejects(limited("/codebuddy/projects", project, acceptsCwd), /directory entry limit/);
});
