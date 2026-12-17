import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { PUBLIC_MOBILE_RELAY_ORIGIN, isPublicRelayBase, joinMobileApi, mobileChannelForOrigin, normalizeMobileServer, publicRelayBase } = loadTsCommonJs("src/shared/publicMobileRelay.ts");
const { createPublicRelayCredentials, hostIdForSecret, loadOrCreatePublicRelayCredentials } = loadTsCommonJs("src/main/web/remoteAccess/publicMobileRelayCredentials.ts");
const { MobileHost } = loadTsCommonJs("src/main/web/MobileHost.ts");

const hostId = "a".repeat(64);
const base = `${PUBLIC_MOBILE_RELAY_ORIGIN}/h/${hostId}`;

test("official relay base is accepted only with its host path", () => {
	assert.equal(publicRelayBase(hostId), base);
	assert.equal(isPublicRelayBase(base), true);
	assert.equal(normalizeMobileServer("https://desktop.example/"), "https://desktop.example");
	assert.equal(mobileChannelForOrigin(base, false), "publicRelay");
	assert.equal(mobileChannelForOrigin("https://phone.example.dev", false), "cloudflareRelay");
	assert.equal(mobileChannelForOrigin(undefined, true), "cloudflare");
	assert.equal(joinMobileApi(base, "/api/mobile/poll?transport=poll").href, `${base}/api/mobile/poll?transport=poll`);
	for (const value of [PUBLIC_MOBILE_RELAY_ORIGIN, `${base}/`, `${base}/extra`, `${PUBLIC_MOBILE_RELAY_ORIGIN}/h/${"g".repeat(64)}`, "https://evil.example/h/" + hostId]) {
		assert.equal(isPublicRelayBase(value), false);
		assert.throws(() => normalizeMobileServer(value));
	}
	assert.throws(() => joinMobileApi(base, "/api/../secret"));
	assert.throws(() => joinMobileApi("https://desktop.example", "https://evil.example/api/state"));
});

test("host credentials are created once and the secret is not the host id", async () => {
	const dir = await mkdtemp(join(tmpdir(), "public-relay-creds-"));
	try {
		const file = join(dir, "mobile-public-relay.json");
		const first = await loadOrCreatePublicRelayCredentials(file);
		const second = await loadOrCreatePublicRelayCredentials(file);
		assert.deepEqual(second, first);
		assert.equal(first.hostId, hostIdForSecret(first.hostSecret));
		assert.notEqual(first.hostId, first.hostSecret);
		const raw = await readFile(file, "utf8");
		assert.match(raw, new RegExp(first.hostSecret));
		assert.equal(createPublicRelayCredentials().hostId.length, 64);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("enabling the official relay publishes its base and does not start another tunnel", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "public-relay-host-"));
	const hosts = [];
	context.after(async () => {
		for (const host of hosts) await host.dispose();
		await rm(dir, { recursive: true, force: true });
	});
	const host = new MobileHost(
		{ listCatalogSessions: async () => [], listProjects: () => [], listSessionRuntimes: () => [], listPendingUiRequests: () => [] },
		join(dir, "devices.json"),
		async () => assert.fail("unexpected quick tunnel"),
		async () => true,
		async () => assert.fail("unexpected tailscale"),
		undefined,
		async (port) => {
			assert.equal(typeof port, "number");
			assert.ok(port > 0);
			return { origin: base, stop() {} };
		},
	);
	hosts.push(host);
	await assert.rejects(() => host.manage({ action: "enable", channel: "publicRelay", retryLocalProxy: true }));
	const status = await host.manage({ action: "enable", channel: "publicRelay" });
	assert.equal(status.state, "ready");
	assert.equal(status.channel, "publicRelay");
	assert.equal(status.baseURL, base);
	assert.match(status.invite.uri, new RegExp(`url=${encodeURIComponent(base)}`));
});
