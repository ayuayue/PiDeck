import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { zstdCompressSync } from "node:zlib";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const reader = loadTsCommonJs("src/main/skillSediment/sessionTranscriptReader.ts");
const { acpSessionArchiveFilePath } = loadTsCommonJs("src/main/acp/AcpSessionArchive.ts");
const { workspaceDirFor } = loadTsCommonJs("src/main/dsh/dshSessionPath.ts");

function makeDir(t) {
	const dir = mkdtempSync(join(tmpdir(), "pideck-sediment-reader-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("readPiSessionTranscript extracts user/assistant, tool calls, stopReason, and skips system/tool", (t) => {
	const dir = makeDir(t);
	const file = join(dir, "s1.jsonl");
	const lines = [
		{ type: "session", id: "s1", cwd: dir },
		{ type: "message", message: { role: "system", content: "BIG SYSTEM PROMPT" } },
		{ type: "message", message: { role: "user", content: "Fix the build" } },
		{
			type: "message",
			message: {
				role: "assistant",
				stopReason: "toolUse",
				content: [
					{ type: "text", text: "Let me check files." },
					{ type: "toolCall", name: "read_file" },
					{ type: "tool_use", name: "run_command" },
				],
			},
		},
		{ type: "message", message: { role: "toolResult", content: "HUGE OUTPUT" } },
		{ type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Fixed and verified." }] } },
		"{half-line",
	];
	writeFileSync(file, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n"), "utf8");

	const snap = reader.readPiSessionTranscript(file);
	assert.equal(snap.totalToolCalls, 2);
	assert.equal(snap.distinctToolNames, 2);
	assert.equal(snap.lastRole, "assistant");
	assert.equal(snap.lastAssistantStopReason, "stop");
	assert.equal(snap.messages.length, 3);
	assert.deepEqual([...snap.messages[1].toolCalls], ["read_file", "run_command"]);
	assert.ok(!snap.messages.some((m) => m.content.includes("BIG SYSTEM PROMPT")));
	assert.ok(!snap.messages.some((m) => m.content.includes("HUGE OUTPUT")));
});

test("readPiSessionTranscript rejects symlink and caps at 2000 messages", (t) => {
	const dir = makeDir(t);
	const realFile = join(dir, "real.jsonl");
	const lines = [];
	for (let i = 0; i < 2010; i += 1) {
		lines.push(JSON.stringify({ type: "message", message: { role: i % 2 === 0 ? "user" : "assistant", content: `m-${i}` } }));
	}
	writeFileSync(realFile, lines.join("\n"), "utf8");
	const snap = reader.readPiSessionTranscript(realFile);
	assert.equal(snap.messages.length, 2000);
	assert.equal(snap.messages[0].content, "m-10");
	assert.equal(snap.messages[1999].content, "m-2009");

	const linkPath = join(dir, "link.jsonl");
	try {
		symlinkSync(realFile, linkPath);
		assert.equal(reader.readPiSessionTranscript(linkPath), null);
	} catch {
		// Some Windows environments disallow symlinks without privilege.
	}
});

test("readAcpSessionTranscript parses archive messages and tool metadata", (t) => {
	const dir = makeDir(t);
	const userData = join(dir, "userData");
	const file = acpSessionArchiveFilePath(userData, "acp-1");
	mkdirSync(join(userData, "acp-sessions"), { recursive: true });
	writeFileSync(
		file,
		JSON.stringify({
			version: 1,
			acpSessionId: "acp-1",
			messages: [
				{ id: "1", role: "user", text: "Run check", agentId: "a", timestamp: 1 },
				{ id: "2", role: "tool", text: "huge log", meta: { toolName: "bash" }, agentId: "a", timestamp: 2 },
				{ id: "3", role: "tool", text: "huge log 2", meta: { name: "edit" }, agentId: "a", timestamp: 3 },
				{ id: "4", role: "assistant", text: "Done", stopReason: "stop", agentId: "a", timestamp: 4 },
			],
		}),
		"utf8",
	);

	const snap = reader.readAcpSessionTranscript(file);
	assert.equal(snap.totalToolCalls, 2);
	assert.equal(snap.distinctToolNames, 2);
	assert.equal(snap.lastAssistantStopReason, "stop");
	assert.equal(snap.messages.length, 2);
	assert.deepEqual([...snap.messages[1].toolCalls], ["bash", "edit"]);
	assert.ok(!snap.messages.some((m) => m.content.includes("huge log")));
});

test("blank ACP and DSH responses cannot inherit an earlier assistant ending", (t) => {
	const dir = makeDir(t);
	const acp = join(dir, "acp.json");
	const dsh = join(dir, "dsh.jsonl");
	const messages = [
		{ role: "assistant", text: "working" },
		{ role: "tool", meta: { toolName: "read" } },
		{ role: "assistant", text: " ", stopReason: "stop" },
	];
	writeFileSync(acp, JSON.stringify({ messages }));
	const snapshot = reader.readAcpSessionTranscript(acp);
	assert.equal(snapshot.lastRole, undefined);
	assert.equal(snapshot.totalToolCalls, 1);
	writeFileSync(dsh, ["working", " "].map((content) => JSON.stringify({ type: "assistant/message", data: { message: { content } } })).join("\n"));
	assert.equal(reader.readDshSessionTranscript(dsh).lastRole, undefined);
});

test("readDshSessionTranscript parses plain and zstd logs and skips subagent sessions", (t) => {
	const dir = makeDir(t);
	const projectDir = join(dir, "proj");
	const dshHome = join(dir, "dsh");
	const sessDir = join(dshHome, "sessions", workspaceDirFor(projectDir), "dsh-1");
	mkdirSync(sessDir, { recursive: true });

	const jsonl = [
		{ type: "session", id: "dsh-1", cwd: projectDir },
		{ type: "user/message", seq: 1, data: { source: { kind: "system" }, content: "injected" } },
		{ type: "user/message", seq: 2, data: { source: { kind: "user" }, content: "Build feature" } },
		{
			type: "assistant/message",
			seq: 3,
			data: {
				message: {
					content: [
						{ type: "text", text: "Working" },
						{ type: "tool_use", name: "grep" },
						{ type: "tool-call", name: "write", id: "t1", arguments: {} },
					],
				},
			},
		},
	]
		.map((item) => JSON.stringify(item))
		.join("\n");

	const zstdFile = join(sessDir, "session.v1.jsonl.zstd");
	writeFileSync(zstdFile, zstdCompressSync(Buffer.from(jsonl, "utf8")));

	const snap = reader.readDshSessionTranscript(zstdFile);
	assert.equal(snap.totalToolCalls, 2);
	assert.equal(snap.distinctToolNames, 2);
	assert.equal(snap.messages.length, 2);
	assert.equal(snap.messages[0].content, "Build feature");
	assert.equal(snap.lastAssistantStopReason, "toolUse");

	const subagentFile = join(dir, "sub.jsonl");
	writeFileSync(subagentFile, JSON.stringify({ type: "session", id: "sub", origin: "subagent" }) + "\n", "utf8");
	assert.equal(reader.readDshSessionTranscript(subagentFile), null);

	const resolved = reader.resolveLocalSessionTranscriptPath({
		record: { id: "deck-1", projectId: "p1", title: "t", backend: "dsh", dshSessionId: "dsh-1" },
		project: { id: "p1", name: "proj", path: projectDir },
		userDataDir: join(dir, "ud"),
		dshHomeDir: dshHome,
	});
	assert.equal(resolved.backend, "dsh");
	assert.equal(resolved.filePath, zstdFile);

	const remoteResolved = reader.resolveLocalSessionTranscriptPath({
		record: { id: "deck-r", projectId: "pr", title: "t", backend: "pi", filePath: "/remote/s.jsonl" },
		project: { id: "pr", name: "remote", locator: { kind: "ssh", hostId: "h1", remotePath: "/remote" } },
		userDataDir: join(dir, "ud"),
	});
	assert.equal(remoteResolved, null);
});
