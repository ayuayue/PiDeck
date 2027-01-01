// Node 20+, no packages. See README.md. Only `delegate` and `cancel` change state.
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { text } from 'node:stream/consumers';

const print = value => console.log(JSON.stringify(value));
class Diagnostic extends Error {}

// Connect directly, never follow redirects or send the token to a proxy.
function connect(path, body, extra = {}) {
  const port = Number(/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/api\/v1\/?$/.exec(process.env.PIDECK_API)?.[1]);
  const token = process.env.PIDECK_TOKEN;
  if (!port || port > 65535) throw new Diagnostic('Copy the local /api/v1 URL into PIDECK_API.');
  if (!token || /\s/.test(token)) throw new Diagnostic('Set PIDECK_TOKEN without the Bearer prefix.');
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port, path, agent: false, method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream',
        ...(body && { 'Content-Type': 'application/json' }), ...extra },
    }, res => {
      if (res.statusCode === 200 || res.statusCode === 202) return resolve(res);
      res.destroy();
      reject(new Diagnostic(`PiDeck HTTP ${res.statusCode}`));
    });
    req.setTimeout(25000, () => req.destroy(Object.assign(new Diagnostic('PiDeck timed out.'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

async function json(path, body, extra) {
  const res = await connect(path, body, extra);
  const data = await text(res);
  return res.statusCode === 202 ? null : JSON.parse(data);
}

async function check() {
  // A grant has at most 100 projects. Compare opaque IDs, not display names.
  const page = await json('/api/v1/projects?limit=100');
  let seq = 0;
  const protocolVersion = '2025-06-18';
  async function rpc(method, params) {
    const id = ++seq;
    const reply = await json('/mcp', { jsonrpc: '2.0', method, params, id },
      method === 'initialize' ? {} : { 'MCP-Protocol-Version': protocolVersion });
    if (reply?.id !== id || !reply.result || reply.result.isError) throw new Diagnostic(`MCP ${method} failed.`);
    return reply.result;
  }
  const hello = await rpc('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'pideck-check', version: '1' } });
  if (hello.protocolVersion !== protocolVersion || hello.serverInfo?.name !== 'PiDeck') throw new Diagnostic('Unexpected MCP server.');
  await json('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { 'MCP-Protocol-Version': protocolVersion });
  const tools = (await rpc('tools/list', {})).tools.map(t => t.name);
  if (!['pideck_list_projects', 'pideck_list_sessions', 'pideck_list_tasks'].every(t => tools.includes(t))) {
    throw new Diagnostic('Missing base MCP tools.');
  }
  const result = await rpc('tools/call', { name: 'pideck_list_projects', arguments: { limit: 100 } });
  const ids = p => p.items.map(item => item.id).sort();
  if (page.total !== page.items.length || JSON.stringify(ids(page)) !== JSON.stringify(ids(result.structuredContent))) {
    throw new Diagnostic('REST and MCP project scopes differ. Refresh the grant and retry.');
  }
  if (!page.total) throw new Diagnostic('No visible projects. Check project paths and grant.');
  print({ ok: true, protocolVersion, projects: page.items, tools });
}

// Only a blank line commits a snapshot. Discard any partial event on disconnect.
async function* snapshots(res) {
  let buffer = '';
  for await (const chunk of res.setEncoding('utf8')) {
    const frames = (buffer + chunk).split(/\r?\n\r?\n/);
    buffer = frames.pop();
    for (const frame of frames) {
      // PiDeck sends one JSON data line per snapshot and comment-only heartbeats.
      if (frame.startsWith('data:')) yield JSON.parse(frame.slice(5));
    }
  }
}

async function watch(ids) {
  const path = `/api/v1/delegations/events?${new URLSearchParams(ids)}`;
  let last, retries = 0;
  for (;;) {
    const start = performance.now();
    let res, received = false;
    try {
      res = await connect(path);
      if (res.statusCode !== 200 || res.headers['content-type']?.split(';')[0] !== 'text/event-stream') {
        throw new Diagnostic('Expected a PiDeck event stream.');
      }
      for await (const receipt of snapshots(res)) {
        const { status } = receipt;
        const terminal = ['done', 'failed', 'rejected', 'cancelled'].includes(status);
        if (receipt.projectId !== ids.projectId || receipt.requestId !== ids.requestId ||
            !(terminal || status === 'pending' || status === 'running')) {
          throw new Diagnostic('Unexpected delegation receipt.');
        }
        received = true;
        if (last !== status) print(receipt);
        if (terminal) return;
        last = status;
      }
    } catch (err) {
      if (!['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ERR_STREAM_PREMATURE_CLOSE'].includes(err.code)) throw err;
    } finally {
      res?.destroy();
    }
    // Healthy 210s connections don't spend the budget for consecutive short failures.
    if (received && performance.now() - start >= 60000) retries = 0;
    if (retries === 3) throw new Diagnostic('Watch interrupted. Run status or watch again with the same IDs.');
    await delay(500 * 2 ** retries);
    retries++;
  }
}

async function main([action = 'check', projectId, requestId, ...rest]) {
  if (!projectId && !requestId && !rest.length) {
    if (action === 'check') return check();
    if (action === 'projects') return print(await json('/api/v1/projects?limit=100'));
  }
  if (!projectId || !requestId || rest.length || !['delegate', 'status', 'watch', 'cancel'].includes(action)) {
    throw new Diagnostic('Usage: check | projects | (delegate|status|watch|cancel) PROJECT_ID REQUEST_ID');
  }
  const ids = { projectId, requestId };
  const path = '/api/v1/delegations';
  if (action === 'watch') return watch(ids);
  if (action === 'status') return print(await json(`${path}?${new URLSearchParams(ids)}`));
  if (action === 'cancel') return print(await json(`${path}/cancel`, ids));
  if (process.stdin.isTTY) throw new Diagnostic('Provide a UTF-8 task on stdin.');
  print(await json(path, { ...ids, message: await text(process.stdin) }));
}

main(process.argv.slice(2)).catch(err => {
  console.error(err instanceof Diagnostic ? err.message : 'PiDeck connection or response error. Check the service and API URL.');
  process.exitCode = 1;
});
