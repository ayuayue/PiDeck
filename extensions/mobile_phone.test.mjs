import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import registerPhone, { phoneConnection, callPhone } from "./mobile_phone.mjs";

const token = "t".repeat(40);
const env = { PIDECK_PHONE_URL: "http://127.0.0.1:18790", PIDECK_PHONE_TOKEN: token };

async function bridge(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  return { ...env, PIDECK_PHONE_URL: `http://127.0.0.1:${server.address().port}` };
}

test("phone bridge accepts only its numeric loopback origin and per-start credential", () => {
  assert.equal(phoneConnection(env).url, "http://127.0.0.1:18790/phone");
  for (const url of ["https://127.0.0.1", "http://localhost", "http://192.168.1.2",
    "http://127.0.0.1/other", "http://user@127.0.0.1", "http://127.0.0.1?token=x"]) {
    assert.throws(() => phoneConnection({ ...env, PIDECK_PHONE_URL: url }));
  }
  assert.throws(() => phoneConnection({ ...env, PIDECK_PHONE_TOKEN: "short" }));
});

test("screen request carries native authorization and returns bounded structured state", async t => {
  const local = await bridge(t, async (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    assert.equal(req.url, "/phone");
    let body = "";
    for await (const chunk of req) body += chunk;
    assert.deepEqual(JSON.parse(body), { action: "screen" });
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ packageName: "fixture.app", nodes: [] }));
  });
  assert.deepEqual(await callPhone({ action: "screen" }, undefined, local), { packageName: "fixture.app", nodes: [] });
});

test("denied native actions remain errors", async t => {
  const local = await bridge(t, (_req, res) => {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Phone control is stopped" }));
  });
  await assert.rejects(callPhone({ action: "click", nodeId: "fresh-node" }, undefined, local), /stopped/);
});

test("native redirects cannot disclose phone credentials", async t => {
  const local = await bridge(t, (_req, res) => {
    res.writeHead(307, { Location: "https://example.invalid/phone" });
    res.end();
  });
  await assert.rejects(callPhone({ action: "screen" }, undefined, local));
});

test("write actions require a current node and bounded text", async () => {
  await assert.rejects(callPhone({ action: "input", text: "x" }, undefined, env), /nodeId/);
  await assert.rejects(callPhone({ action: "input", nodeId: "n", text: "x".repeat(16001) }, undefined, env), /16000/);
  await assert.rejects(callPhone({ action: "scroll", nodeId: "n", direction: "up" }, undefined, env), /direction/);
  await assert.rejects(callPhone({ action: "grant_permission" }, undefined, env), /Unsupported/);
});

test("registered tool exposes only the supported Android actions", () => {
  let tool;
  registerPhone({ registerTool(value) { tool = value; } });
  assert.equal(tool.name, "phone");
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(tool.parameters.properties.action.enum, ["screen", "click", "input", "scroll", "back", "home"]);
});
