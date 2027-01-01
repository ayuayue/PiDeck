// Only launched by Rust external_agent_clients, never uses the user's PiDeck settings.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const { FIXTURE_ORIGIN: origin, FIXTURE_AGENT: token, FIXTURE_READER: reader, ...base } = process.env;
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && token && reader, 'Run via cargo test external_agent_clients');
const env = { ...base, PIDECK_API: `${origin}/api/v1`, PIDECK_TOKEN: token };
const js = [process.execPath, 'client.mjs'];
const py = process.platform === 'win32' ? ['py', '-3', 'client.py'] : ['python3', 'client.py'];
const message = '仅作联调，不要执行。🧪';
function run([bin, ...args], command, options = {}, expectedError) {
  const result = spawnSync(bin, [...args, ...command], {
    timeout: 15000, encoding: 'utf8', input: message, env: { ...env, ...options },
  });
  if (result.error) throw result.error;
  assert(![token, reader].some(t => (result.stdout + result.stderr).includes(t)), 'unexpected token output');
  assert.equal(result.status, expectedError ? 1 : 0, result.stderr);
  if (expectedError) return assert.match(result.stderr, expectedError);
  return JSON.parse(result.stdout);
}

const check = run(js, ['check']);
assert(check.ok && check.tools.length === 6 && check.tools.includes('pideck_delegate_task'));
assert.deepEqual(check.projects.map(p => p.name), ['Alpha']);
const projectId = check.projects[0].id;
const readOnly = { PIDECK_TOKEN: reader };
const other = run(js, ['check'], readOnly);
assert.equal(other.tools.length, 3);
assert.deepEqual(other.projects.map(p => p.name), ['Bravo']);
run(py, ['delegate', other.projects[0].id, 'no-permission'], readOnly, /403/);
run(js, ['check'], { PIDECK_TOKEN: 'invalid' }, /401/);

const config = JSON.parse(readFileSync('pi.mcp.json', 'utf8')).mcpServers.pideck;
const endpoint = new URL(config.url.replace('<port>', new URL(origin).port));
assert.equal(endpoint.href, `${origin}/mcp`);
const headers = { Authorization: config.headers.Authorization.replace('${PIDECK_TOKEN}', token) };
const client = new Client({ name: 'pideck-smoke', version: '1' });
try {
  await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers, redirect: 'error' } }));
  assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), check.tools.sort());
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert(!result.isError, name);
    return result.structuredContent;
  };
  assert.deepEqual((await call('pideck_list_projects', {})).items, check.projects);
  for (const [cli, peer, requestId] of [[py, js, 'from-py'], [js, py, 'from-js']]) {
    assert.deepEqual(run(cli, ['projects']).items, check.projects);
    run(cli, ['projects'], { PIDECK_API: 'https://example.invalid/api/v1' }, /PIDECK_API/);
    const ids = [projectId, requestId];
    const pending = { projectId, requestId, status: 'pending' };
    assert.deepEqual(run(cli, ['delegate', ...ids]), pending);
    assert.deepEqual(await call('pideck_delegate_task', { projectId, requestId, message }), pending);
    assert.deepEqual(run(peer, ['status', ...ids]), pending);
    const [bin, ...args] = cli;
    const child = spawn(bin, [...args, 'watch', ...ids], { env, timeout: 15000 });
    const closed = once(child, 'close');
    try {
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      assert.deepEqual(JSON.parse((await lines.next()).value), pending);
      const cancelled = { ...pending, status: 'cancelled' };
      assert.deepEqual(run(peer, ['cancel', ...ids]), cancelled);
      assert.deepEqual(JSON.parse((await lines.next()).value), cancelled);
      assert.equal((await closed)[0], 0);
      assert.deepEqual(await call('pideck_get_delegation', { projectId, requestId }), cancelled);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  }
} finally {
  await client.close();
}
