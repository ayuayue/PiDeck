import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Run with the installed pi package available through NODE_PATH (or a local
// node_modules). Exercise its real write tool and mutation queue.
const require = createRequire(import.meta.url);
const sdk = require.resolve.paths("@earendil-works/pi-coding-agent")
  .map((root) => join(root, "@earendil-works/pi-coding-agent/dist/index.js")).find(existsSync);
assert.ok(sdk, "pi SDK must be installed locally or available through NODE_PATH");
const hook = registerHooks({ resolve(specifier, context, next) {
  return specifier === "@earendil-works/pi-coding-agent"
    ? { url: pathToFileURL(sdk).href, shortCircuit: true } : next(specifier, context);
} });
const { default: register } = await import("./pi-deck-local-tools.ts");
hook.deregister();

function harness() {
  const tools = new Map();
  const handlers = new Map();
  register({
    registerTool: (tool) => tools.set(tool.name, tool),
    registerMcpServer: () => {},
    on: (name, handler) => handlers.set(name, handler),
  });
  return { write: tools.get("write"), result: handlers.get("tool_result"), end: handlers.get("agent_end") };
}

async function workspace(t) {
  const cwd = await mkdtemp(join(tmpdir(), "pideck-change-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return cwd;
}

test("orchestration registers only the host-provided authenticated endpoint", (t) => {
  const keys = ["PIDECK_V2_ORCHESTRATION_URL", "PIDECK_V2_ORCHESTRATION_TOKEN"];
  const previous = keys.map((key) => process.env[key]);
  t.after(() => keys.forEach((key, i) => previous[i] === undefined ? delete process.env[key] : process.env[key] = previous[i]));
  const calls = [];
  const api = { registerTool() {}, on() {}, registerMcpServer: (name, config) => calls.push({ name, config }) };
  delete process.env[keys[0]];
  delete process.env[keys[1]];
  register(api);
  assert.equal(calls.filter((c) => c.name === "pideck-v2-orchestration").length, 0);
  process.env[keys[0]] = "http://127.0.0.1:12345/mcp";
  process.env[keys[1]] = "test-token";
  register(api);
  const entry = calls.find((c) => c.name === "pideck-v2-orchestration");
  assert.ok(entry);
  assert.equal(entry.config.url, process.env[keys[0]]);
  assert.equal(entry.config.headers.Authorization, "Bearer test-token");
  assert.equal(entry.config.exposure, "direct");
});

test("write records the original file rather than an empty addition", async (t) => {
  const cwd = await workspace(t);
  const h = harness();
  await writeFile(join(cwd, "note.txt"), "before\n");
  const result = await h.write.execute("w1", { path: "note.txt", content: "after\n" }, undefined, undefined, { cwd });
  assert.match(result.details.patch, /-before\n\+after/);
  assert.match(result.details.patch, /^--- note.txt\n\+\+\+ note.txt/);
  assert.equal(await readFile(join(cwd, "note.txt"), "utf8"), "after\n");
});

test("concurrent writes capture their actual sequential originals", async (t) => {
  const cwd = await workspace(t);
  const h = harness();
  await writeFile(join(cwd, "note.txt"), "original\n");
  const [first, second] = await Promise.all([
    h.write.execute("w1", { path: "note.txt", content: "first\n" }, undefined, undefined, { cwd }),
    h.write.execute("w2", { path: "note.txt", content: "second\n" }, undefined, undefined, { cwd }),
  ]);
  assert.match(first.details.patch, /-original\n\+first/);
  assert.match(second.details.patch, /-first\n\+second/);
});

test("new files and refused captures preserve normal write behavior", async (t) => {
  const cwd = await workspace(t);
  const h = harness();
  const created = await h.write.execute("new", { path: "new.txt", content: "created\n" }, undefined, undefined, { cwd });
  assert.match(created.details.patch, /@@ -0,0 \+1,1 @@\n\+created/);
  await writeFile(join(cwd, "large.txt"), "x".repeat((1 << 20) + 1));
  const skipped = await h.write.execute("large", { path: "large.txt", content: "small\n" }, undefined, undefined, { cwd });
  assert.equal(skipped.details, undefined);
  assert.equal(await readFile(join(cwd, "large.txt"), "utf8"), "small\n");
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(h.write.execute("cancelled", { path: "new.txt", content: "wrong" }, cancelled.signal, undefined, { cwd }));
  assert.equal(await readFile(join(cwd, "new.txt"), "utf8"), "created\n");
});

test("nested patches reach the persisted wrapper result without failed edits", () => {
  const h = harness();
  const patch = "--- note.txt\n+++ note.txt\n@@ -1 +1 @@\n-old\n+new\n";
  h.result({ toolCallId: "parent/1", parentToolCallId: "parent", details: { patch }, isError: false });
  h.result({ toolCallId: "parent/2", parentToolCallId: "parent", details: { patch: "failed" }, isError: true });
  const result = h.result({ toolCallId: "parent", details: { calls: [{ name: "edit" }] }, isError: false });
  assert.equal(result.details.patch, patch);
  assert.equal(result.details.calls[0].name, "edit");
  assert.equal(h.result({ toolCallId: "parent", details: {}, isError: false }), undefined);
  h.result({ toolCallId: "failed-parent/1", parentToolCallId: "failed-parent", details: { patch }, isError: false });
  const partial = h.result({ toolCallId: "failed-parent", details: { calls: [{ name: "edit" }] }, isError: true });
  assert.equal(partial.details.patch, patch);
  h.result({ toolCallId: "cancelled/1", parentToolCallId: "cancelled", details: { patch }, isError: false });
  h.end();
  assert.equal(h.result({ toolCallId: "cancelled", details: {}, isError: false }), undefined);
});

test("oversized nested groups cannot masquerade as a complete later edit", () => {
  const h = harness();
  h.result({ toolCallId: "group/1", parentToolCallId: "group", details: { patch: "x".repeat((2 << 20) + 1) }, isError: false });
  h.result({ toolCallId: "group/2", parentToolCallId: "group", details: { patch: "later" }, isError: false });
  const result = h.result({ toolCallId: "group", parentToolCallId: "root", details: { calls: [] }, isError: false });
  assert.equal(result.details.patch, "");
  const root = h.result({ toolCallId: "root", details: {}, isError: false });
  assert.equal(root.details.patch, "");
});
