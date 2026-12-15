import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ExternalRelayArgumentError, freePort, parseExternalRelayMode, runExternalRelayAcceptance } from "../mobile-capacitor/e2e-native/external-relay.mjs";

const ORIGIN = "https://relay.pideck.dev";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = fileURLToPath(new URL("../mobile-capacitor/e2e-native/pair-chat.mjs", import.meta.url));

function env(overrides = {}) {
	return { PIDECK_MOBILE_RELAY_ORIGIN: ORIGIN, PIDECK_MOBILE_RELAY_PORT: "18444", ...overrides };
}

function invalid(input, pattern, baseline = env()) {
	assert.throws(
		() => parseExternalRelayMode(["--external-relay"], { ...baseline, ...input }),
		(error) => {
			assert.ok(error instanceof ExternalRelayArgumentError);
			assert.match(error.message, pattern);
			return true;
		},
	);
}

test("a transport mode must be explicit and cannot be combined", () => {
	assert.throws(
		() => parseExternalRelayMode([], {}),
		(error) => error instanceof ExternalRelayArgumentError && /Explicit --quick-tunnel or --external-relay required/.test(error.message),
	);
	assert.throws(
		() => parseExternalRelayMode(["--quick-tunnel", "--external-relay"], env()),
		(error) => error instanceof ExternalRelayArgumentError && /exactly one transport/.test(error.message),
	);
	assert.deepEqual(parseExternalRelayMode(["--quick-tunnel", "--cycles=2"], {}), { mode: "quick-tunnel" });
});

test("external relay mode validates the fixed domain through the product normalizer", () => {
	assert.deepEqual(parseExternalRelayMode(["--external-relay"], env()), { mode: "external-relay", origin: ORIGIN, port: 18444 });
	assert.deepEqual(parseExternalRelayMode(["--external-relay"], env({ PIDECK_MOBILE_RELAY_ORIGIN: "relay.pideck.dev", PIDECK_MOBILE_RELAY_PORT: " 18445 " })), { mode: "external-relay", origin: ORIGIN, port: 18445 });
	invalid({ PIDECK_MOBILE_RELAY_ORIGIN: "" }, /PIDECK_MOBILE_RELAY_ORIGIN is required/);
	invalid({ PIDECK_MOBILE_RELAY_PORT: "" }, /PIDECK_MOBILE_RELAY_PORT is required/);
	invalid({ PIDECK_MOBILE_RELAY_ORIGIN: "http://relay.pideck.dev" }, /Invalid fixed-domain relay configuration/);
	invalid({ PIDECK_MOBILE_RELAY_ORIGIN: "https://127.0.0.1" }, /Invalid fixed-domain relay configuration/);
	invalid({ PIDECK_MOBILE_RELAY_ORIGIN: "https://relay.trycloudflare.com" }, /Invalid fixed-domain relay configuration/);
	invalid({ PIDECK_MOBILE_RELAY_ORIGIN: "https://example.com" }, /Invalid fixed-domain relay configuration/);
	invalid({ PIDECK_MOBILE_RELAY_ORIGIN: "https://relay.pideck.dev/path" }, /Invalid fixed-domain relay configuration/);
	invalid({ PIDECK_MOBILE_RELAY_PORT: "80" }, /Invalid fixed-domain relay configuration/);
	invalid({ PIDECK_MOBILE_RELAY_PORT: "70000" }, /Invalid fixed-domain relay configuration/);
	invalid({ PIDECK_MOBILE_RELAY_PORT: "18x" }, /Invalid fixed-domain relay configuration/);
	invalid({ PIDECK_MOBILE_RELAY_PORT: "8765" }, /Refusing the desktop web port 8765/);
	assert.throws(
		() => parseExternalRelayMode(["--external-relay", "--cycles=2"], env()),
		(error) => error instanceof ExternalRelayArgumentError && /accepts no other arguments/.test(error.message),
	);
});

test("pair-chat rejects invalid external transport arguments before native flows", { timeout: 60000 }, () => {
	const env = { ...process.env };
	delete env.PIDECK_MOBILE_RELAY_ORIGIN;
	delete env.PIDECK_MOBILE_RELAY_PORT;
	delete env.PIDECK_MOBILE_RELAY_TOKEN;
	const missing = spawnSync(process.execPath, [CLI, "--external-relay"], { cwd: ROOT, env, encoding: "utf8", timeout: 30000, windowsHide: true });
	assert.equal(missing.status, 2);
	assert.match(missing.stderr, /PIDECK_MOBILE_RELAY_ORIGIN is required/);
	assert.equal(missing.stdout, "");
	const both = spawnSync(process.execPath, [CLI, "--quick-tunnel", "--external-relay"], {
		cwd: ROOT,
		env: { ...env, PIDECK_MOBILE_RELAY_ORIGIN: ORIGIN, PIDECK_MOBILE_RELAY_PORT: "18444" },
		encoding: "utf8",
		timeout: 30000,
		windowsHide: true,
	});
	assert.equal(both.status, 2);
	assert.match(both.stderr, /exactly one transport/);
});

test("a busy fixed port fails with a persisted report and never binds another port", { timeout: 20000 }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-external-relay-busy-"));
	const port = await freePort();
	const blocker = createServer();
	await new Promise((resolveListen, rejectListen) => {
		blocker.once("error", rejectListen);
		blocker.listen(port, "127.0.0.1", resolveListen);
	});
	try {
		await assert.rejects(runExternalRelayAcceptance({ origin: ORIGIN, port, dir, quiet: true }), (error) => {
			assert.match(error.message, /fixed-domain listener rebuilt/);
			assert.equal(error.reportFile, join(dir, "report.json"));
			return true;
		});
		const report = JSON.parse(await readFile(join(dir, "report.json"), "utf8"));
		assert.equal(report.ok, false);
		assert.equal(report.checks.length, 2);
		assert.equal(report.checks[0].ok, true);
		assert.equal(report.checks[1].ok, false);
		assert.equal(report.checks[1].state, "disabled");
		assert.equal(report.tunnel.detections, 0);
		assert.equal(report.tunnel.spawns, 0);
		assert.equal(report.configFileCreated, false);
		// A failed run must not leave pairing state behind either.
		assert.equal(report.privateDirRemoved, true);
		assert.equal(existsSync(join(dir, "private")), false);
	} finally {
		await new Promise((resolveClose) => blocker.close(resolveClose));
		await rm(dir, { recursive: true, force: true });
	}
});

test("a poisoned tunnel token env is never read or persisted by external mode", { timeout: 40000 }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-external-relay-"));
	const port = await freePort();
	const previous = process.env.PIDECK_MOBILE_RELAY_TOKEN;
	process.env.PIDECK_MOBILE_RELAY_TOKEN = "poison-token-that-must-not-be-read";
	try {
		const report = await runExternalRelayAcceptance({ origin: ORIGIN, port, dir, quiet: true });
		assert.equal(report.ok, true);
		assert.equal(
			report.checks.every((entry) => entry.ok),
			true,
		);
		assert.equal(report.relay?.hasToken, false);
		assert.equal(report.relay?.source, "default");
		assert.equal(report.relay?.origin, ORIGIN);
		assert.equal(report.relay?.port, port);
		assert.equal(report.tunnel.detections, 0);
		assert.equal(report.tunnel.spawns, 0);
		assert.equal(report.configFileCreated, false);
		assert.equal(report.pairing?.exchange, 200);
		assert.equal(report.pairing?.transport, "poll");
		assert.equal(report.pairing?.approvals, 1);
		assert.equal(report.rebuild?.deviceCount, 1);
		assert.equal(report.rebuild?.approvals, 1);
		assert.equal(report.rebuild?.reusedToken, true);
		assert.equal(report.rebuild?.inviteRecreated, false);
		assert.equal(report.portBusy?.issue, "relayPortBusy");
		assert.equal(report.portBusy?.serverStarted, false);
		assert.equal(report.portRecovery?.state, "ready");
		assert.equal(report.portRecovery?.port, port);
		assert.equal(report.portRecovery?.devices, 1);
		// The digest-carrying private working copy is deleted; the evidence report is what remains.
		assert.equal(report.privateDirRemoved, true);
		assert.equal(existsSync(join(dir, "private")), false);
		assert.equal(existsSync(join(dir, "private", "devices.json")), false);
		const persisted = JSON.parse(await readFile(join(dir, "report.json"), "utf8"));
		assert.equal(persisted.ok, true);
		assert.equal(persisted.privateDirRemoved, true);
		assert.equal(persisted.pairing?.deviceId, report.pairing?.deviceId);
	} finally {
		if (previous === undefined) delete process.env.PIDECK_MOBILE_RELAY_TOKEN;
		else process.env.PIDECK_MOBILE_RELAY_TOKEN = previous;
		await rm(dir, { recursive: true, force: true });
	}
});
