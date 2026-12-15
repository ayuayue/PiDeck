/** From repo root: node mobile-capacitor/e2e/fixed-relay.mjs (Node 24, OpenSSL, built dist).
 * Browser-only DNS mapping and test certificate. No external tunnel, native hardware or model calls.
 */
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { createServer as tcp } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright';
import { loadTsCommonJs } from '../../tests/helpers/loadTsCommonJs.mjs';
import { nativeBridge } from './nativeBridge.ts';

const { MobileHost } = loadTsCommonJs('src/main/web/MobileHost.ts', { globals: { fetch, Response, ReadableStream } });
const { mobileRelay } = loadTsCommonJs('src/main/web/remoteAccess/mobileRelay.ts');
const { WebWorkspaceRoutes } = loadTsCommonJs('src/main/web/WebWorkspaceRoutes.ts');
const domain = 'fixed-loopback.pideck.dev', origin = `https://${domain}`;
const dist = resolve('mobile-capacitor/dist');
mkdirSync('.alma', { recursive: true });
const dir = mkdtempSync(resolve('.alma/fixed-ui-')), priv = join(dir, 'private');
mkdirSync(priv, { mode: 0o700 });
const report = { started: new Date(), scope: 'Chromium touch + dist, mocked native bridge, loopback TLS reverse proxy, real external MobileHost, controlled session', origin, ok: false, checks: [], http: {}, errors: [] };
let host, browser, edge, approval, emit, resume, page, stage = 'init', approvals = 0, forwarding = false;
const messages = [], prompts = [], agentId = 'dsh:demo';
const session = { id: 'demo', projectId: 'sandbox', title: 'Offline project', backend: 'dsh', source: 'dsh', status: 'idle', createdAt: Date.now(), updatedAt: Date.now() };
const save = () => writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2));
const count = key => report.http[key] ?? 0;
function check(name, ok, detail = {}) {
  stage = name;
  report.checks.push({ name, ok: !!ok, ...detail }); save();
  console.log(ok ? 'PASS' : 'FAIL', name, detail);
  if (!ok) throw Error(name);
}
async function until(name, test, ms = 18000) {
  stage = name;
  const end = Date.now() + ms;
  do { if (await test()) return; await wait(100); } while (Date.now() < end);
  throw Error(name + ' timeout');
}
const listen = server => new Promise((yes, no) => server.once('error', no).listen(0, '127.0.0.1', () => yes(server.address().port)));
const close = server => new Promise(done => { server.close(done); server.closeAllConnections?.(); });
const projects = () => [{ id: 'sandbox', name: 'Local project', path: priv }];
const deps = {
  subscribePiEvents: () => () => {}, subscribeAgentChannelEvents(cb) { emit = cb; return () => {}; }, getSessionIdForAgent: () => session.id,
  listProjects: projects, listCatalogSessions: async () => [session], listSessions: async () => [session],
  listSessionRuntimes: () => [{ agentId, projectId: 'sandbox', sessionId: session.id, runtimeGeneration: 1, status: 'idle' }],
  listPendingUiRequests: () => [], listModels: async () => [], listAgentProfiles: () => [], listSessionSubagents: () => [], listSessionTodo: () => null,
  getSessionRuntimeState: async target => ({ ok: true, value: { target, value: { status: 'idle', isStreaming: false } } }),
  listSessionRuntimeCommands: async target => ({ ok: true, value: { target, value: [] } }),
  readSessionMessagePage: async () => ({ messages, total: messages.length, nextBefore: null }),
  readSessionMessages: async () => ({ messages, total: messages.length, windowStart: 0, truncated: false }),
  sendSessionPrompt: async ({ sessionId, message, requestId }, device) => {
    if (sessionId !== session.id || !device || message !== `question-${prompts.length + 1}`) return { accepted: false };
    const n = prompts.push({ device, requestId });
    const stream = (text, done) => emit(agentId, 'agents:text-stream', { agentId, text, done, turnEnded: done });
    messages.push({ id: requestId, agentId, role: 'user', text: message, timestamp: Date.now() });
    resume = () => {
      const text = `reply-${n} complete`;
      messages.push({ id: `a${n}`, agentId, role: 'assistant', text, timestamp: Date.now() });
      stream(text, false); stream(text, true);
    };
    stream(`reply-${n}`, false);
    return { accepted: true };
  },
};
const forbidden = async () => { throw Error('unexpected tunnel'); };
function createHost() {
  const relay = mobileRelay({ file: join(priv, 'mobile-relay.json'), defaults: {}, detectBinary: () => { throw Error('unexpected managed mode'); } });
  const h = new MobileHost(deps, join(priv, 'devices.json'), forbidden, async (name, signal) => {
    approvals++;
    return new Promise(resolve => { approval = { name, resolve }; signal.addEventListener('abort', () => resolve(false), { once: true }); });
  }, forbidden, relay);
  const templates = async () => ({ templates: [] });
  const workspace = new WebWorkspaceRoutes({ listProjects: projects, promptTemplates: { list: templates, listByProject: templates }, assets: { listSkills: async () => ({ skills: [], locations: [] }) } });
  h.workspaceRoutes = { handle: async (url, req, res) => req.method === 'GET' && ['/api/skills','/api/prompt-templates'].includes(url.pathname) && workspace.handle(url, req, res) };
  return h;
}
function proxy(port, req, res) {
  report.edgeRequests ??= [];
  if (report.edgeRequests.length < 10) report.edgeRequests.push({ host: req.headers.host, path: new URL(req.url, origin).pathname });
  if (!forwarding || req.headers.host !== domain || !req.url.startsWith('/api/')) { res.destroy(); return; }
  const u = new URL(req.url, origin);
  const key = `${req.method} ${u.pathname}${u.searchParams.get('transport') === 'poll' ? ' poll' : ''}`;
  const local = request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: { ...req.headers, 'x-forwarded-proto': 'https' }, agent: false }, reply => {
    const k = `${key} ${reply.statusCode}`;
    report.http[k] = count(k) + 1;
    res.writeHead(reply.statusCode, reply.headers); reply.pipe(res);
    reply.on('error', () => res.destroy());
  });
  local.on('error', () => res.destroy()); res.on('close', () => local.destroy()); req.pipe(local);
}
const input = () => page.locator('textarea:visible').first();
const snap = name => page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' });
const visible = text => page.getByText(text, { exact: true }).filter({ visible: true }).first().isVisible();
const has = async text => (await page.locator('body').innerText()).includes(text);
async function send(n) {
  stage = 'send ' + n;
  if (n === 1) await input().fill('question-1');
  await page.locator('[data-testid^="web-composer-send"]:visible').first().click();
  await until('incremental reply ' + n, () => has(`reply-${n}`));
  check('received partial reply ' + n, prompts.length === n && !!resume && !(await has(`reply-${n} complete`)));
  resume(); resume = undefined;
  await until('final reply ' + n, () => has(`reply-${n} complete`));
  check('one rendered final reply ' + n, (await page.locator('body').innerText()).split(`reply-${n} complete`).length === 2);
  await snap('chat-' + n);
}
console.log('Evidence', dir); save();
try {
  const probe = tcp(), port = await listen(probe); await close(probe);
  host = createHost();
  const saved = await host.manage({ action: 'relay-save', relay: { origin, port, external: true } });
  check('external relay saved with no tunnel token', saved.relay?.origin === origin && saved.relay.port === port && saved.relay.hasToken === false);
  const enable = { action: 'enable', channel: 'cloudflareRelay' };
  const first = await host.manage(enable);
  check('actual MobileHost fixed listener and invitation', first.state === 'ready' && first.channel === enable.channel && first.invite?.baseURL === origin && first.devices.length === 0);
  stage = 'local TLS';
  execFileSync('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1', '-subj', `/CN=${domain}`, '-addext', `subjectAltName=DNS:${domain}`, '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: priv, stdio: 'ignore' });
  const cert = readFileSync(join(priv, 'cert.pem'));
  const spki = createHash('sha256').update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  edge = createServer({ key: readFileSync(join(priv, 'key.pem')), cert }, (q, r) => proxy(port, q, r));
  const tlsPort = await listen(edge); forwarding = true;
  browser = await chromium.launch({ args: ['--no-proxy-server', `--host-resolver-rules=MAP ${domain}:443 127.0.0.1:${tlsPort}, MAP * ~NOTFOUND`, `--ignore-certificate-errors-spki-list=${spki}`] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en-US', serviceWorkers: 'block' });
  // Chromium LNA permission applies only to this browser context and the fixture shell.
  await context.grantPermissions(['local-network-access'], { origin: 'http://localhost' });
  page = await context.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(error.name));
  report.consoleErrors = [];
  page.on('console', msg => { if(msg.type() === 'error' && report.consoleErrors.length < 6) report.consoleErrors.push(msg.text().replace(/[\w-]{32,}/g, '[redacted]')); });
  report.networkErrors = [];
  page.on('requestfailed', req => { if (req.url().startsWith(origin + '/api/')) report.networkErrors.push({ path: new URL(req.url()).pathname, error: req.failure()?.errorText }); });
  await page.addInitScript(nativeBridge, 'ios');
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname.startsWith('/api/')) return route.continue();
    if (url.origin === 'http://localhost' && (url.pathname === '/' || /^\/assets\/[\w.-]+$/.test(url.pathname))) return route.fulfill({ path: join(dist, url.pathname === '/' ? 'index.html' : url.pathname.slice(1)) });
    return route.abort();
  });
  stage = 'pairing UI';
  await page.goto('http://localhost/');
  const primary = page.locator('.pairing-card footer button[data-primary]').first();
  await primary.click(); await page.waitForSelector('body[data-camera=on]');
  await page.evaluate(rawValue => window.dispatchEvent(new CustomEvent('mock-native', { detail: { name: 'BarcodeScanner:barcodesScanned', data: { barcodes: [{ rawValue }] } } })), first.invite.uri);
  const address = page.locator('#server-origin');
  await address.waitFor({ state: 'visible' });
  const shown = await address.innerText();
  check('fixed address visible before confirmation', shown === origin && approvals === 0, { shown: shown.replace(/[\w-]{32,}/g, '[redacted]'), approvals });
  await primary.click(); await until('approval', () => approval);
  const digits = await page.locator('.pairing-card b').innerText();
  check('six matching digits', /^\d{6}$/.test(digits) && approval.name.endsWith(' · ' + digits)); approval.resolve(true);
  await page.locator('.mobile-sidebar-toggle:visible').first().click();
  if (!(await visible(session.title))) await page.getByText('Local project', { exact: true }).filter({ visible: true }).first().click();
  await page.getByText(session.title, { exact: true }).filter({ visible: true }).first().click();
  await send(1);
  const id = (await host.manage({ action: 'status' })).devices[0]?.deviceId;
  check('fixed domain negotiated polling', !!id && count('GET /api/events poll 200') > 0 && count('POST /api/chat poll 200') === 1);
  await input().fill('question-2');
  const before = count('GET /api/state 200');
  forwarding = false; await context.setOffline(true); edge.closeAllConnections();
  await until('offline event', () => page.evaluate(() => !navigator.onLine));
  await host.dispose(); await wait(1200);
  check('offline draft preserved without submission', await input().inputValue() === 'question-2' && prompts.length === 1);
  session.title = 'Recovered project'; session.updatedAt = Date.now();
  host = createHost();
  const restored = await host.manage(enable);
  check('new MobileHost reloaded fixed config and device', restored.state === 'ready' && restored.relay?.source === 'saved' && restored.relay?.port === port && restored.baseURL === origin && !restored.invite && restored.devices.length === 1 && restored.devices[0].deviceId === id);
  const t = Date.now(); forwarding = true; await context.setOffline(false);
  await until('updated title in chat', () => visible(session.title), 35000);
  check('new state rendered and draft intact', count('GET /api/state 200') > before && await input().inputValue() === 'question-2' && await has('reply-1 complete'), { renderedMs: Date.now() - t });
  await snap('recovered'); await send(2);
  check('one approval and one successful exchange', approvals === 1 && count('POST /api/pair/exchange 200') === 1);
  check('two unique sends from same paired device', prompts.length === 2 && new Set(prompts.map(x => x.requestId)).size === 2 && prompts.every(x => x.device === id) && count('POST /api/chat poll 200') === 2);
  await host.manage({ action: 'revoke', deviceId: id });
  await until('back to pairing after revoke', () => primary.isVisible(), 38000);
  check('401 and zero devices', count('POST /api/mobile/poll 401') + count('GET /api/state 401') > 0 && !(await host.manage({ action: 'status' })).devices.length);
  await snap('revoked');
  check('no unhandled UI errors or upstream 5xx', !report.errors.length && !Object.keys(report.http).some(k => / 5\d\d$/.test(k)));
  report.ok = true;
} catch (error) {
  report.failedAt = stage; console.error(stage, error.name, error.message.split('\n')[0].replace(/[\w-]{32,}/g, '[redacted]'));
  console.error(JSON.stringify(report.networkErrors));
  if (page) { console.error((await page.locator('body').innerText()).replace(/[\w-]{32,}/g, '[redacted]').slice(0,1200)); await snap('failure').catch(() => {}); }
  process.exitCode = 1;
} finally {
  forwarding = false; approval?.resolve(false);
  await browser?.close(); if (edge) await close(edge); await host?.dispose();
  rmSync(priv, { recursive: true, force: true, maxRetries: 3 });
  report.finished = new Date(); save(); console.log(JSON.stringify({ ok: report.ok, checks: report.checks.length, http: report.http }));
}
