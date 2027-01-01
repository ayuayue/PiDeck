// Exercise both CLIs over real sockets without waiting for PiDeck's 210s cutoff.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';
import test from 'node:test';

const ids = { projectId: 'project+A', requestId: 'test-1' };
const pending = { ...ids, status: 'pending' };
const running = { ...ids, status: 'running' };
const done = { ...ids, status: 'done', text: '完成 🎉', truncated: false };
const frame = receipt => `data: ${JSON.stringify(receipt)}\n\n`;
const python = process.platform === 'win32' ? ['py', '-3'] : ['python3'];

for (const [bin, ...args] of [[process.execPath, 'client.mjs'], [...python, 'client.py']]) {
  async function run(respond, action = 'watch') {
    const calls = [];
    const server = createServer((req, res) => {
      calls.push([req.method, req.url]);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      respond(res, calls.length);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const env = { ...process.env, PIDECK_TOKEN: 'local-fixture-only',
        PIDECK_API: `http://127.0.0.1:${server.address().port}/api/v1` };
      const child = spawn(bin, [...args, action, ids.projectId, ids.requestId], {
        cwd: new URL('.', import.meta.url), env, timeout: 12000,
      });
      child.stdin.end();
      const [[code], out, err] = await Promise.all([once(child, 'close'), text(child.stdout), text(child.stderr)]);
      assert.notEqual(code, null, 'client timed out');
      assert(!(out + err).includes(env.PIDECK_TOKEN), 'unexpected token output');
      const expected = action === 'watch' ? ['GET', `/api/v1/delegations/events?${new URLSearchParams(ids)}`]
        : ['POST', '/api/v1/delegations/cancel'];
      for (const call of calls) assert.deepEqual(call, expected);
      return { code, err, count: calls.length, rows: out.trim().split('\n').filter(Boolean).map(JSON.parse) };
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }

  const name = args.at(-1);
  test(`${name}: resume EOF and interrupted chunks, emit only complete changed snapshots`, async () => {
    const result = await run((res, n) => {
      if (n === 1) return res.end(frame(pending));
      if (n === 2) {
        // Drop a chunked connection mid-event, after the data line but before its blank delimiter.
        const partial = frame({ ...ids, status: 'failed' }).trimEnd() + '\n';
        return res.write(frame(pending) + ': keep-alive\n\n' + frame(running) + partial, () => res.destroy());
      }
      const bytes = Buffer.from(frame(running) + frame(done));
      const split = bytes.indexOf('🎉') + 1;
      res.write(bytes.subarray(0, split));
      res.end(bytes.subarray(split));
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(result.count, 3);
    assert.deepEqual(result.rows, [pending, running, done]);
  });

  test(`${name}: revoked grant stops reconnection`, async () => {
    const result = await run((res, n) => n === 1 ? res.end(frame(pending)) : res.writeHead(401).end());
    assert.equal(result.code, 1);
    assert.match(result.err, /401/);
    assert.equal(result.count, 2);
    assert.deepEqual(result.rows, [pending]);
  });

  test(`${name}: repeated short streams cannot loop indefinitely`, async () => {
    const result = await run(res => res.end(frame(pending)));
    assert.equal(result.code, 1);
    assert.equal(result.count, 4);
    assert.deepEqual(result.rows, [pending]);
    assert.match(result.err, /status/);
  });

  test(`${name}: never output a different task or retry invalid responses`, async () => {
    const result = await run(res => res.end(frame({ ...done, requestId: 'other' })));
    assert.equal(result.code, 1);
    assert.equal(result.count, 1);
    assert.deepEqual(result.rows, []);
  });

  test(`${name}: interrupted POST is never replayed`, async () => {
    const result = await run(res => res.destroy(), 'cancel');
    assert.equal(result.code, 1);
    assert.equal(result.count, 1);
  });
}
