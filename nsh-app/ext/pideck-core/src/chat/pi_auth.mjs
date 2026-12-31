// Run by the desktop core with the selected local pi installation. Only UI events go to stdout.
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';

const [core, providerId, method, authPath] = process.argv.slice(1);
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const controller = new AbortController();
const { signal } = controller;
const timeout = setTimeout(() => controller.abort(), 10 * 60_000);
const sdk = name => import(pathToFileURL(join(core, name + '.js')).href);
let input;
let sequence = 0;
let pending;
function prompt({ type, message, options, placeholder, signal: step }) {
  const id = ++sequence;
  const active = step ? AbortSignal.any([signal, step]) : signal;
  return new Promise((resolve, reject) => {
    active.throwIfAborted();
    const abort = () => {
      pending = undefined;
      send({ event: 'clear' });
      reject(active.reason);
    };
    active.addEventListener('abort', abort, { once: true });
    pending = answer => {
      if (answer.id !== id || typeof answer.value !== 'string') return;
      if (options && !options.some(option => option.id === answer.value)) return;
      pending = undefined;
      active.removeEventListener('abort', abort);
      send({ event: 'clear' });
      resolve(answer.value);
    };
    send({ event: 'prompt', id, type, message, placeholder, options: options?.map(({ id, label }) => ({ id, label })) });
  });
}
function notify(event) {
  if (event.type !== 'auth_url' && event.type !== 'device_code') return;
  const url = new URL(event.url ?? event.verificationUri);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
  send({ event: 'browser', url: url.href, code: event.userCode, instructions: event.instructions });
}
async function main() {
  const { ModelRuntime } = await sdk('model-runtime');
  const { AuthStorage, readStoredCredential } = await sdk('auth-storage');
  // Do not load overlays, resolve credentials, run key commands or refresh catalogs for discovery.
  const runtime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false, credentials: AuthStorage.inMemory() });
  if (!providerId) {
    send(runtime.getProviders().map(({ id, name, auth }) => ({
      id, name, apiKey: !!auth?.apiKey?.login, oauth: auth?.oauth?.name,
    })).filter(item => item.apiKey || item.oauth));
    return;
  }
  const provider = runtime.getProvider(providerId);
  const auth = method === 'oauth' ? provider?.auth?.oauth : provider?.auth?.apiKey;
  if (!auth?.login) throw new Error();
  input = createInterface({ input: process.stdin });
  input.on('line', line => pending?.(JSON.parse(line)));
  input.on('close', () => controller.abort());
  const previous = readStoredCredential(providerId, authPath);
  if (previous) {
    const answer = await prompt({ type: 'select', message: '替换该供应商已有的 pi 凭据？', options: [{ id: 'replace', label: '确认替换' }] });
    if (answer !== 'replace') throw new Error();
  }
  const credential = await auth.login({ signal, prompt, notify });
  signal.throwIfAborted();
  if (credential.type !== method) throw new Error();
  if (method === 'api_key' && !credential.key?.trim() && !Object.keys(credential.env ?? {}).length) throw new Error();
  // Compare again inside pi's file lock: another login/refresh may have won while the browser was open.
  await AuthStorage.create(authPath).modify(providerId, async current => {
    signal.throwIfAborted();
    if (!isDeepStrictEqual(previous, current)) throw new Error();
    return credential;
  }, { signal });
  send({ event: 'done' });
}
try {
  await main();
} catch {
  // Provider errors may contain an authorization code, request URL or token.
  process.exitCode = 1;
} finally {
  clearTimeout(timeout);
  input?.close();
  process.stdin.unref?.();
}
