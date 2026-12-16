/** Fixed-domain external-relay acceptance.
 *
 * This is a host-side loopback contract test: it uses the production MobileHost +
 * mobileRelay external mode, but never starts cloudflared, an AVD, or a public
 * listener. It proves the fixed-domain listener can be rebuilt on the same
 * origin/port without re-pairing, and refuses to fall back when the port is busy.
 *
 * Run from the repository root:
 *   PIDECK_MOBILE_RELAY_ORIGIN=https://relay.pideck.dev \
 *   PIDECK_MOBILE_RELAY_PORT=18444 \
 *   node mobile-capacitor/e2e-native/pair-chat.mjs --external-relay
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadTsCommonJs } from '../../tests/helpers/loadTsCommonJs.mjs';

const MOBILE_ORIGIN = 'http://localhost';
const MOBILE_USER_AGENT = 'PiDeckMobile/1';
const MOBILE_TOKEN = /^pdm_[\w-]{43}$/;

export class ExternalRelayArgumentError extends Error {
	constructor(message) {
		super(message);
		this.name = 'ExternalRelayArgumentError';
	}
}

let relayModule;
function relayApi() {
	relayModule ??= loadTsCommonJs('src/main/web/remoteAccess/mobileRelay.ts');
	return relayModule;
}

/**
 * Parse the explicit transport mode. Quick-tunnel arguments stay untouched so the
 * existing AVD acceptance keeps its current behavior and safety gates.
 */
export function parseExternalRelayMode(argv = [], env = process.env) {
	const quick = argv.includes('--quick-tunnel');
	const external = argv.includes('--external-relay');
	if (quick && external) throw new ExternalRelayArgumentError('Choose exactly one transport: --quick-tunnel or --external-relay');
	if (!quick && !external) throw new ExternalRelayArgumentError('Explicit --quick-tunnel or --external-relay required; neither mode is enabled implicitly');
	if (!external) return { mode: 'quick-tunnel' };

	const extra = argv.filter((arg) => arg !== '--external-relay');
	if (extra.length) throw new ExternalRelayArgumentError(`External relay mode accepts no other arguments: ${extra.join(' ')}`);

	const origin = typeof env.PIDECK_MOBILE_RELAY_ORIGIN === 'string' ? env.PIDECK_MOBILE_RELAY_ORIGIN.trim() : '';
	const rawPort = typeof env.PIDECK_MOBILE_RELAY_PORT === 'string' ? env.PIDECK_MOBILE_RELAY_PORT.trim() : '';
	if (!origin) throw new ExternalRelayArgumentError('PIDECK_MOBILE_RELAY_ORIGIN is required for --external-relay');
	if (!rawPort) throw new ExternalRelayArgumentError('PIDECK_MOBILE_RELAY_PORT is required for --external-relay');

	let config;
	try {
		// The product validator is authoritative: https bare host, public name, port 1024-65535.
		config = relayApi().normalizeRelayConfig({ origin, port: rawPort, external: true });
	} catch (error) {
		throw new ExternalRelayArgumentError(`Invalid fixed-domain relay configuration: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (Object.hasOwn(config, 'token')) throw new ExternalRelayArgumentError('External relay mode must never resolve a tunnel token');
	if (config.port === 8765) throw new ExternalRelayArgumentError('Refusing the desktop web port 8765; choose a dedicated relay port');
	return { mode: 'external-relay', origin: config.origin, port: config.port };
}

function syntheticDeps(projectRoot, session) {
	const messages = [];
	return {
		subscribePiEvents: () => () => {},
		subscribeAgentChannelEvents: () => () => {},
		getSessionIdForAgent: () => session.id,
		listProjects: () => [{ id: 'sandbox', name: 'Synthetic fixed-domain project', path: projectRoot }],
		listCatalogSessions: async () => [session],
		listSessions: async () => [session],
		listSessionRuntimes: () => [{ agentId: 'dsh:demo', projectId: 'sandbox', sessionId: session.id, runtimeGeneration: 1, status: 'idle' }],
		listPendingUiRequests: () => [],
		listModels: async () => [],
		listAgentProfiles: () => [],
		listSessionSubagents: () => [],
		listSessionTodo: () => null,
		getSessionRuntimeState: async (target) => ({ ok: true, value: { target, value: { status: 'idle', isStreaming: false } } }),
		listSessionRuntimeCommands: async (target) => ({ ok: true, value: { target, value: [] } }),
		readSessionMessagePage: async () => ({ messages, total: messages.length, nextBefore: null }),
		readSessionMessages: async () => ({ messages, total: messages.length, windowStart: 0, truncated: false }),
		// The acceptance never dispatches a prompt; returning false keeps the route honest.
		sendSessionPrompt: async () => ({ accepted: false }),
	};
}

async function freePort() {
	const server = createServer();
	await new Promise((resolveListen, rejectListen) => {
		server.once('error', rejectListen);
		server.listen(0, '127.0.0.1', resolveListen);
	});
	const port = server.address().port;
	await new Promise((resolveClose) => server.close(resolveClose));
	return port;
}

function listenBlocker(port) {
	const server = createServer();
	return new Promise((resolveListen, rejectListen) => {
		server.once('error', rejectListen);
		server.listen(port, '127.0.0.1', () => resolveListen(server));
	});
}

function closeServer(server) {
	return new Promise((resolveClose) => {
		if (!server) return resolveClose();
		server.close(() => resolveClose());
	});
}

/**
 * Run the fixed-domain loopback acceptance against the product host.
 * Options are the already parsed origin/port plus an evidence directory.
 * The run keeps only report.json: the private working copy (pairing devices, relay config,
 * synthetic project) is removed in finally so no token digest or device id survives it.
 * The caller owns the remaining directory lifecycle (the CLI keeps evidence; tests remove it).
 */
export async function runExternalRelayAcceptance({ origin, port, dir, quiet = false } = {}) {
	const { MobileHost } = loadTsCommonJs('src/main/web/MobileHost.ts');
	const { mobileRelay, normalizeRelayConfig } = relayApi();
	const config = normalizeRelayConfig({ origin, port, external: true });
	if (Object.hasOwn(config, 'token')) throw new ExternalRelayArgumentError('External relay mode must never resolve a tunnel token');

	const workDir = dir ?? mkdtempSync(resolve('.alma/external-relay-'));
	const privateDir = join(workDir, 'private');
	const projectRoot = join(privateDir, 'project');
	const relayFile = join(privateDir, 'mobile-relay.json');
	const devicesFile = join(privateDir, 'devices.json');
	mkdirSync(projectRoot, { recursive: true });

	const report = {
		mode: 'external-relay',
		transport: 'Fixed-domain external relay (loopback contract only; no tunnel, no AVD, no public listener)',
		runtime: 'synthetic in-memory project; real MobileHost, mobileRelay external mode, WebServiceManager and MobilePairing',
		origin: config.origin,
		port: config.port,
		started: new Date().toISOString(),
		checks: [],
		http: {},
		tunnel: { detections: 0, spawns: 0 },
		configFileCreated: false,
		privateDirRemoved: false,
		ok: false,
	};
	const reportFile = join(workDir, 'report.json');
	const save = () => writeFileSync(reportFile, JSON.stringify(report, null, 2));
	const say = (...args) => {
		if (!quiet) console.log(...args);
	};
	function check(label, ok, detail = {}) {
		report.checks.push({ label, ok: Boolean(ok), ...detail });
		save();
		say(ok ? 'PASS' : 'FAIL', label, JSON.stringify(detail));
		if (!ok) throw new Error(label);
	}
	function bump(key) {
		report.http[key] = (report.http[key] ?? 0) + 1;
	}

	const session = {
		id: 'demo',
		projectId: 'sandbox',
		title: 'Synthetic fixed-domain session',
		source: 'dsh',
		backend: 'dsh',
		status: 'idle',
		createdAt: Date.now(),
		updatedAt: Date.now(),
	};
	const deps = syntheticDeps(projectRoot, session);
	const approval = { count: 0 };

	function makeRelay() {
		return mobileRelay({
			file: relayFile,
			// Intentionally only origin/port: no mobileRelayDefaults() and no tunnel token.
			defaults: { origin: config.origin, port: config.port },
			detectBinary: () => {
				report.tunnel.detections++;
				throw new Error('cloudflared detection must not run in external relay mode');
			},
			spawnFn: () => {
				report.tunnel.spawns++;
				throw new Error('cloudflared spawn must not run in external relay mode');
			},
		});
	}

	function makeHost() {
		const relay = makeRelay();
		const host = new MobileHost(
			deps,
			devicesFile,
			async () => {
				throw new Error('legacy cloudflare transport must not start in external relay mode');
			},
			async () => {
				approval.count++;
				return true;
			},
			async () => {
				throw new Error('tailscale transport must not start in external relay mode');
			},
			relay,
		);
		return { host, relay };
	}

	let host;
	let relay;
	let rebuilt;
	let blocker;
	let busyHost;
	let token;
	let deviceId;
	const base = `http://127.0.0.1:${config.port}`;

	async function request(path, { method = 'GET', accessToken, requestOrigin = MOBILE_ORIGIN, body, headers = {} } = {}) {
		const response = await fetch(base + path, {
			method,
			headers: {
				...(requestOrigin ? { origin: requestOrigin } : {}),
				'user-agent': MOBILE_USER_AGENT,
				...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
				...headers,
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(8000),
		});
		const text = await response.text();
		let json;
		try {
			json = JSON.parse(text);
		} catch {
			json = undefined;
		}
		bump(`${method} ${path.split('?')[0]} ${response.status}`);
		return { status: response.status, headers: response.headers, text, json };
	}

	try {
		check('no tunnel token in external relay config', !Object.hasOwn(config, 'token'), { keys: Object.keys(config) });
		({ host, relay } = makeHost());
		const enabled = await host.manage({ action: 'enable', channel: 'cloudflareRelay' });
		const address = host.listener.server?.address();
		check(
			'fixed-domain listener rebuilt on the requested loopback port',
			enabled.state === 'ready' &&
				enabled.baseURL === config.origin &&
				enabled.invite?.baseURL === config.origin &&
				address?.address === '127.0.0.1' &&
				address?.port === config.port &&
				host.listener.mobileOnly === true,
			{ state: enabled.state, port: address?.port, mobileOnly: host.listener.mobileOnly },
		);
		check(
			'external relay controls the listener without a tunnel',
			!existsSync(relayFile) && report.tunnel.detections === 0 && report.tunnel.spawns === 0,
			{ configFile: existsSync(relayFile), detect: report.tunnel.detections, spawn: report.tunnel.spawns },
		);
		const info = await relay.info();
		report.relay = info;
		check('relay info is external and tokenless', info.configured === true && info.hasToken === false && info.origin === config.origin && info.port === config.port, info);

		const unauth = await request('/api/state');
		const preflight = await request('/api/state', {
			method: 'OPTIONS',
			headers: { 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' },
		});
		const nonApi = await request('/', { requestOrigin: undefined });
		check(
			'mobile policy stays enforced before pairing',
			unauth.status === 401 &&
				preflight.status === 204 &&
				preflight.headers.get('access-control-allow-origin') === MOBILE_ORIGIN &&
				nonApi.status === 404,
			{ state: unauth.status, preflight: preflight.status, nonApi: nonApi.status },
		);

		const invite = enabled.invite;
		const denied = await request('/api/pair/exchange', {
			method: 'POST',
			requestOrigin: 'https://attacker.example.dev',
			body: { code: invite.code, deviceName: 'Wrong origin' },
		});
		check('pair exchange rejects a non-mobile origin', denied.status === 403 && approval.count === 0, { status: denied.status, approvals: approval.count });

		const exchange = await request('/api/pair/exchange', {
			method: 'POST',
			body: { code: invite.code, deviceName: 'Fixed-domain phone' },
		});
		token = exchange.json?.token;
		deviceId = exchange.json?.deviceId;
		check(
			'pair exchange returns one durable poll device',
			exchange.status === 200 && MOBILE_TOKEN.test(token ?? '') && typeof deviceId === 'string' && approval.count === 1,
			{ status: exchange.status, transport: exchange.json?.transport },
		);
		const status = await host.manage({ action: 'status' });
		check('host reports exactly one paired device', status.state === 'ready' && status.devices.length === 1 && status.devices[0].deviceId === deviceId, { devices: status.devices.length });

		const state = await request('/api/state', { accessToken: token });
		const files = await request('/api/files', { accessToken: token });
		check(
			'authenticated production state route exposes only the synthetic project',
			state.status === 200 &&
				state.json?.projects?.length === 1 &&
				state.json.projects[0].name === 'Synthetic fixed-domain project' &&
				state.json.projects[0].path === projectRoot &&
				state.json.sessions?.some((entry) => entry.id === session.id) === true &&
				files.status === 404,
			{ state: state.status, projects: state.json?.projects?.length, sessions: state.json?.sessions?.length, files: files.status },
		);

		const stored = JSON.parse(readFileSync(devicesFile, 'utf8'));
		check(
			'only a digest and the fixed origin are persisted',
			stored.length === 1 &&
				stored[0].deviceId === deviceId &&
				stored[0].origin === config.origin &&
				typeof stored[0].digest === 'string' &&
				!JSON.stringify(stored).includes(token) &&
				!JSON.stringify(stored).includes('pdm_'),
			{ deviceId: stored[0]?.deviceId, origin: stored[0]?.origin },
		);

		await host.dispose();
		check('first host releases its fixed port', host.listener.server === null && approval.count === 1, { serverClosed: host.listener.server === null });

		({ host: rebuilt, relay } = makeHost());
		const restarted = await rebuilt.manage({ action: 'enable', channel: 'cloudflareRelay' });
		const rebuiltAddress = rebuilt.listener.server?.address();
		check(
			'fixed-domain rebuild reaches ready on the same origin and port',
			restarted.state === 'ready' &&
				restarted.baseURL === config.origin &&
				restarted.invite === undefined &&
				restarted.devices.length === 1 &&
				restarted.devices[0].deviceId === deviceId &&
				rebuiltAddress?.address === '127.0.0.1' &&
				rebuiltAddress?.port === config.port,
			{ state: restarted.state, devices: restarted.devices.length, port: rebuiltAddress?.port },
		);
		const reused = await request('/api/state', { accessToken: token });
		check(
			'pre-rebuild device token still authenticates without pairing again',
			reused.status === 200 && approval.count === 1 && reused.json?.projects?.length === 1,
			{ status: reused.status, approvals: approval.count },
		);

		await rebuilt.dispose();
		blocker = await listenBlocker(config.port);
		({ host: busyHost, relay } = makeHost());
		const busy = await busyHost.manage({ action: 'enable', channel: 'cloudflareRelay' });
		check(
			'busy fixed port reports relayPortBusy and never falls back',
			busy.issue === 'relayPortBusy' &&
				busy.state === 'disabled' &&
				busy.invite === undefined &&
				busyHost.listener.server === null &&
				report.tunnel.detections === 0 &&
				report.tunnel.spawns === 0,
			{ issue: busy.issue, state: busy.state, server: busyHost.listener.server !== null },
		);

		report.pairing = { deviceId, approvals: approval.count, exchange: exchange.status, transport: exchange.json?.transport };
		report.rebuild = {
			deviceId,
			deviceCount: restarted.devices.length,
			approvals: approval.count,
			reusedToken: reused.status === 200,
			inviteRecreated: restarted.invite !== undefined,
		};
		report.portBusy = { issue: busy.issue, serverStarted: busyHost.listener.server !== null };

		await closeServer(blocker);
		blocker = undefined;
		const recovered = await busyHost.manage({ action: 'enable', channel: 'cloudflareRelay' });
		const recoveredAddress = busyHost.listener.server?.address();
		check(
			'released fixed port recovers on the same host without a fallback port',
			recovered.state === 'ready' &&
				recovered.baseURL === config.origin &&
				recovered.devices.length === 1 &&
				recovered.devices[0].deviceId === deviceId &&
				recoveredAddress?.address === '127.0.0.1' &&
				recoveredAddress?.port === config.port,
			{ state: recovered.state, port: recoveredAddress?.port, devices: recovered.devices.length },
		);
		report.portRecovery = { state: recovered.state, port: recoveredAddress?.port, devices: recovered.devices.length };

		report.configFileCreated = existsSync(relayFile);
		report.ok = true;
	} catch (error) {
		if (error && typeof error === 'object') error.reportFile = reportFile;
		throw error;
	} finally {
		await busyHost?.dispose().catch(() => {});
		await rebuilt?.dispose().catch(() => {});
		await host?.dispose().catch(() => {});
		await closeServer(blocker);
		report.tunnel = { detections: report.tunnel.detections, spawns: report.tunnel.spawns };
		report.configFileCreated = existsSync(relayFile);
		// The report is the only evidence worth keeping; everything under private/ is run state.
		// A locked file must not cost the report: record the failure and let the caller assert it.
		try {
			rmSync(privateDir, { recursive: true, force: true });
		} catch (error) {
			report.cleanupError = error instanceof Error ? error.message : String(error);
		}
		report.privateDirRemoved = !existsSync(privateDir);
		save();
	}
	return { ...report, reportFile, dir: workDir, cleanup: () => rmSync(workDir, { recursive: true, force: true }) };
}

export { freePort };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		const mode = parseExternalRelayMode(process.argv.slice(2), process.env);
		if (mode.mode !== 'external-relay') throw new ExternalRelayArgumentError('This helper only runs the external relay mode');
		const result = await runExternalRelayAcceptance({ origin: mode.origin, port: mode.port });
		console.log('Evidence:', result.dir);
		process.exit(result.ok ? 0 : 1);
	} catch (error) {
		console.error('ERROR', error instanceof Error ? error.message : error);
		if (error && typeof error === 'object' && 'reportFile' in error) console.error('Report:', error.reportFile);
		process.exitCode = error instanceof ExternalRelayArgumentError ? 2 : 1;
	}
}
