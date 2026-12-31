// Launch stock pi against a loopback-only, scripted OpenAI-compatible provider.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const read = ['tree', { window: 7 }];
const scroll = ['scroll', { window: 7, dy: 96 }];
const fill = ['type', { window: 7, label: 'Name', replace: true, text: 'Test' }];
const city = ['type', { window: 7, label: 'City', replace: true, text: '杭州' }];
const submit = ['press', { window: 7, label: 'Submit' }];
const calls = [null, ['apps'], read, ['tree', { window: 8 }], ['screenshot', { window: 7 }], read, scroll, scroll, scroll, scroll, ['status'], null, ['apps'], null, null,
  ['apps'], read, ['type', { window: 7, label: 'Name', replace: true, text: 'Test' }],
  read, scroll, read, scroll, read, scroll, read,
  ['key', { window: 7, key: 'End' }], ['screenshot', { window: 7 }], ['click', { window: 7, x: 1, y: 2 }], null,
  ['apps'], ['tree', { window: 7, role: 'Button' }], ['press', { window: 7 }], null,
  ['apps'], read, scroll, ['tree', { window: 8 }], ['scroll', { window: 8, dy: -48 }], read, scroll, read, scroll, null,
  ['apps'], null, ['apps'], null,
  ['apps'], read, scroll, scroll, ['apps'], scroll, scroll, ['screenshot', { window: 7 }], null,
  ['apps'], ['tree', { window: 10 }], null,
  ['apps'], ['key', { window: 7, key: 'Home' }], read,
  ['key', { window: 7, key: 'PageDown' }], read,
  ['key', { window: 7, key: 'Enter' }], scroll, ['apps'], null,
  ['apps'], ['key', { window: 7, key: 'Home' }], ['tree', { window: 7, waitForLabel: 'Name' }], null,
  ['apps'], ['key', { window: 7, key: 'PageDown' }], ['tree', { window: 7, waitForLabel: 'Name' }],
  ['type', { window: 7, replace: true, text: 'Test' }], ['tree', { window: 7, waitForTextChange: '' }],
  ['tree', { window: 7, waitUntilGone: 'Loading' }], ['tree', { window: 7, waitForLabel: 'Never' }], null,
  ['apps'], ['tree', { window: 8, waitForLabel: 'Never' }], null,
  ['apps'], ['screenshot', { window: 9 }], read, scroll, read, null,
  ['apps'], ['click', { window: 7, x: 1, y: 2 }], ['screenshot', { window: 7 }],
  ['click', { window: 7, x: 20, y: 30 }], read, null,
  ['apps'], scroll, read, ['scroll', { window: 7, dy: -48 }], scroll,
  ['scroll', { window: 7, dy: -144 }], scroll, scroll, read, scroll, null,
  ['apps'], read, scroll, read, scroll, read, null,
  ['apps'], read, fill, read, submit, ['tree', { window: 7, waitForLabel: 'Saved' }], null,
  ['apps'], read, fill, read, submit, null,
  ['apps'], read, fill, submit, read, submit, ['apps'], ['key', { window: 7, key: 'Enter' }], null,
  ['apps'], read, fill, read, city, read, read, submit, ['tree', { window: 7, waitForLabel: 'Saved' }], null,
  ['apps'], read, fill, read, city, read, read, submit, null,
  ['apps'], read, fill, read, city, read, submit, null,
  ['apps'], read, fill, read, submit, ['tree', { window: 7, waitForLabel: 'Saved' }], submit, null,
  ['apps'], read, fill, read, submit, read, ['apps'], ['key', { window: 7, key: 'Enter' }], null,
  ['apps'], read, fill, read, submit, read, ['apps'], read, submit, null];
const report = [];
const server = createServer(async (req, res) => {
  let data = '';
  for await (const part of req) data += part;
  const { messages, tools = [] } = JSON.parse(data);
  const call = calls[report.length];
  const latest = JSON.stringify(messages.slice(-2));
  const tree = calls[report.length - 1]?.[0] === 'tree' && messages.at(-1).content?.startsWith('{')
    ? JSON.parse(messages.at(-1).content) : undefined;
  const elements = tree?.elements;
  if (call?.[1]?.waitForTextChange === '') call[1].waitForTextChange = calls[report.length - 1][1].ref;
  const control = elements?.[0];
  if (['type', 'press'].includes(call?.[0]) && !call[1].label) call[1].ref = control.ref;
  const description = verb => tools.find(tool => tool.function.name === 'cua_' + verb)?.function.description ?? '';
  report.push({
    reuse: description('apps').includes('resets') && description('tree').includes('same window') && description('scroll').includes('same step') && description('scroll').includes('6'),
    verified: elements?.[0]?.value === 'Test',
    needsRead: latest.includes('请先重新读取原窗口'),
    blocked: latest.includes('输入未通过核对'),
    waitStatus: tree?.waitStatus,
    form: tree?.formObservation,
    duplicate: messages.at(-1).content?.includes('不要重复提交') === true,
    scrollObservation: tree?.scrollObservation,
    y: control?.at[1],
    needsShot: latest.includes('请先获取同一窗口的新截图'),
    moved: latest.includes('目标窗口已变化'),
    stale: latest.includes('控件已变化'),
    offscreen: messages.at(-1).content?.includes('窗口已最小化') === true,
    relist: messages.at(-1).content?.includes('请先调用 cua_apps') === true,
    background: description('apps').includes('onScreen') && description('apps').includes('without mayDisturb'),
    popup: latest.includes('出现新窗口') && !latest.includes('Confirm'),
    refreshed: latest.includes('Confirm'),
    empty: elements?.length === 0,
    active: tools.filter(tool => tool.function.name.startsWith('cua_')).length,
    listed: latest.includes('Fixture'),
    restricted: latest.includes('Restricted') && !latest.includes('Hidden caption') && !latest.includes('Blocked') && !latest.includes('block.exe'),
    scrolled: latest.includes('scrolled'),
    leaked: data.includes('Private scroll content') || data.includes('Private echo'),
    changed: latest.includes('changed'),
    unsupported: latest.includes('不支持此操作'),
    image: latest.match(/data:image\/png;base64,[A-Za-z0-9+/=]+/)?.[0],
    denied: latest.includes('用户拒绝'),
    stopped: latest.includes('操作已停止'),
  });
  writeFileSync('report.json', JSON.stringify(report));
  const delta = call ? { tool_calls: [{
    index: 0, type: 'function', id: `test${report.length}`,
    function: { name: `cua_${call[0]}`, arguments: JSON.stringify(call[1] ?? {}) },
  }] } : { content: 'ok' };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [chunk, reason] of [[{ role: 'assistant', ...delta }, null], [{}, call ? 'tool_calls' : 'stop']]) {
    const choices = [{ index: 0, delta: chunk, finish_reason: reason }];
    res.write(`data: ${JSON.stringify({ id: 'test', model: 'fake', object: 'chat.completion.chunk', choices })}\n\n`);
  }
  res.end('data: [DONE]\n\n');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const provider = {
  baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'dummy',
  models: [{ id: 'fake', name: 'Fake', input: ['text', 'image'], contextWindow: 64000, maxTokens: 4000 }],
};
writeFileSync('models.json', JSON.stringify({ providers: { localtest: provider } }));
const dir = process.cwd();
const { PATH, SystemRoot, TEMP, TMP } = process.env;
const child = spawn(process.execPath, [process.env.PIDECK_CUA_TEST_CLI, ...process.argv.slice(2),
  '--no-session', '--no-extensions', '--no-mcp', '--no-skills', '--no-context-files', '--model', 'localtest/fake'], {
  env: { PATH, SystemRoot, TEMP, TMP, HOME: dir, USERPROFILE: dir, PI_CODING_AGENT_DIR: dir },
  stdio: 'inherit',
});
child.once('exit', code => process.exit(code ?? 1));
