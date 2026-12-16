import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import { PathSnapshot, readZipEntries, scanApkForNeedles } from "../mobile-capacitor/e2e-native/updater-acceptance-lib.mjs";
import { HEALTH_BODY, HEALTH_PATH, HTTP_DOWNGRADE_MESSAGE, REDIRECT_HTTP_DOWNGRADE_PATH, REDIRECT_RELATIVE_PATH, REDIRECT_UNLISTED_HOST_PATH, TARGET_PATH, classifyUpdateRejection, createFixtureServer, redirectPlan, unlistedHostMessage } from "../mobile-capacitor/e2e-native/fixture-server.mjs";
import {
	LOCAL_HTTPS_HOST,
	LOCAL_HTTPS_PORT,
	LOCAL_HTTPS_UNLISTED_HOST,
	LOOPBACK_BIND_ADDRESS,
	LocalHttpsBindError,
	LocalHttpsPortError,
	debugTrustFilesAreDebugOnly,
	findOpenssl,
	generateTestCertificate,
	installDebugTrust,
	removeTestCertificate,
	renderNetworkSecurityConfig,
	startLocalHttps,
} from "../mobile-capacitor/e2e-native/local-https.mjs";

const openssl = findOpenssl();
const TARGET_BYTES = Buffer.from("pideck-target-apk-body".repeat(64));

function fixtureHttpServer(body = "ok\n") {
	const server = createServer((req, res) => {
		if (req.url === HEALTH_PATH) {
			res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
			res.end(body);
			return;
		}
		res.writeHead(200, { "Content-Type": "application/octet-stream" });
		res.end("apk-bytes");
	});
	return new Promise((resolve) => {
		server.listen(0, "127.0.0.1", () => resolve(server));
	});
}

function httpsGet({ port, ca, path, servername = LOCAL_HTTPS_HOST }) {
	return new Promise((resolve) => {
		const req = httpsRequest(
			{
				host: "127.0.0.1",
				port,
				servername,
				ca,
				path,
				method: "GET",
				rejectUnauthorized: true,
				headers: { host: servername, connection: "close" },
				timeout: 15000,
			},
			(res) => {
				const chunks = [];
				res.on("data", (chunk) => {
					chunks.push(chunk);
				});
				res.on("end", () =>
					resolve({
						status: res.statusCode,
						headers: res.headers,
						body: Buffer.concat(chunks),
						authorized: res.socket?.authorized ?? null,
						protocol: res.socket?.getProtocol?.() ?? null,
					}),
				);
			},
		);
		req.on("timeout", () => req.destroy(new Error("probe timed out")));
		req.on("error", (error) => resolve({ error: `${error.code ?? ""} ${error.message}`.trim() }));
		req.end();
	});
}

function getJson(port, path) {
	return new Promise((resolve) => {
		const request = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers: { connection: "close" } }, (res) => {
			let body = "";
			res.setEncoding("utf8");
			res.on("data", (chunk) => {
				body += chunk;
			});
			res.on("end", () => resolve({ status: res.statusCode, body }));
		});
		request.on("error", (error) => resolve({ error: error.message }));
		request.end();
	});
}

test("test CA signs a leaf whose SAN is exactly the AVD-facing host", { skip: !openssl && "openssl missing" }, () => {
	const root = mkdtempSync(join(tmpdir(), "local-https-cert-"));
	try {
		const dir = join(root, "certs");
		const certificate = generateTestCertificate({ dir, host: LOCAL_HTTPS_HOST, days: 2 });
		assert.equal(certificate.host, LOCAL_HTTPS_HOST);
		assert.match(certificate.san, new RegExp(`DNS:${LOCAL_HTTPS_HOST.replace(/[.]/g, "\\.")}`));
		// The adversarial redirect host must never be trusted by this certificate.
		assert.equal(certificate.san.includes(LOCAL_HTTPS_UNLISTED_HOST), false);
		assert.match(certificate.caPem, /BEGIN CERTIFICATE/);
		assert.match(certificate.serverKeyPem, /BEGIN PRIVATE KEY/);
		assert.match(certificate.caCertSha256, /^[0-9a-f]{64}$/);
		assert.match(certificate.serverCertSha256, /^[0-9a-f]{64}$/);
		// Every artifact lives under the run workspace so cleanup can prove removal.
		for (const path of [certificate.caCertPath, certificate.caKeyPath, certificate.serverCertPath, certificate.serverKeyPath]) {
			assert.ok(path.startsWith(dir), `${path} escaped the certificate directory`);
		}
		removeTestCertificate(certificate);
		assert.equal(existsSync(dir), false);
		assert.equal(existsSync(certificate.caKeyPath), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("security snapshot restores a debug trust directory that did not exist before", () => {
	const root = mkdtempSync(join(tmpdir(), "local-https-trust-"));
	try {
		const androidApp = join(root, "android", "app");
		mkdirSync(join(androidApp, "src", "main", "res", "xml"), { recursive: true });
		const mainManifest = join(androidApp, "src", "main", "AndroidManifest.xml");
		writeFileSync(mainManifest, '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application /></manifest>\n');
		const mainBefore = readFileSync(mainManifest, "utf8");

		const snapshot = new PathSnapshot(join(root, "backup")).add("android-debug-source", join(androidApp, "src", "debug")).capture();

		const certificate = generateTestCertificate({ dir: join(root, "certs"), host: LOCAL_HTTPS_HOST, days: 1 });
		installDebugTrust({ androidAppDir: androidApp, caPem: certificate.caPem, host: LOCAL_HTTPS_HOST });
		const trust = debugTrustFilesAreDebugOnly(androidApp);
		assert.deepEqual(trust, {
			debugManifestReferencesConfig: true,
			debugConfigTrustsCa: true,
			mainManifestHasNetworkSecurityConfig: false,
			releaseSourceSetExists: false,
		});
		// The CA is only reachable through the debug source set's raw resource.
		assert.equal(readFileSync(join(androidApp, "src", "debug", "res", "raw", "pideck_local_https_ca.pem"), "utf8"), certificate.caPem);

		const results = snapshot.restore();
		assert.deepEqual(
			results.map((entry) => ({ key: entry.key, restored: entry.restored })),
			[{ key: "android-debug-source", restored: "absent" }],
		);
		assert.equal(existsSync(join(androidApp, "src", "debug")), false);
		assert.equal(readFileSync(mainManifest, "utf8"), mainBefore);
		assert.equal(existsSync(join(androidApp, "src", "release")), false);
		removeTestCertificate(certificate);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("network security config trusts the test CA for one host and keeps the system store", () => {
	const xml = renderNetworkSecurityConfig(LOCAL_HTTPS_HOST);
	assert.match(xml, /<base-config cleartextTrafficPermitted="false">/);
	assert.match(xml, new RegExp(`<domain includeSubdomains="false">${LOCAL_HTTPS_HOST.replace(/[.]/g, "\\.")}</domain>`));
	assert.match(xml, /<certificates src="@raw\/pideck_local_https_ca" \/>/);
	assert.equal((xml.match(/<certificates src="system" \/>/g) ?? []).length, 2);
	assert.throws(() => renderNetworkSecurityConfig("bad host"), /unusable network security host/);
});

test("redirect fixtures plan exact same-origin Locations and refuse a shared host", () => {
	const plan = redirectPlan({
		host: LOCAL_HTTPS_HOST,
		unlistedHost: LOCAL_HTTPS_UNLISTED_HOST,
		port: 8443,
	});
	assert.deepEqual(
		plan.map((entry) => ({ path: entry.path, status: entry.status, location: entry.location })),
		[
			{ path: REDIRECT_RELATIVE_PATH, status: 302, location: "target.apk" },
			{ path: REDIRECT_UNLISTED_HOST_PATH, status: 302, location: `https://${LOCAL_HTTPS_UNLISTED_HOST}${TARGET_PATH}` },
			{ path: REDIRECT_HTTP_DOWNGRADE_PATH, status: 302, location: `http://${LOCAL_HTTPS_HOST}:8443${TARGET_PATH}` },
		],
	);
	assert.throws(() => redirectPlan({ host: LOCAL_HTTPS_HOST, unlistedHost: LOCAL_HTTPS_HOST }), /must differ from the allowed host/);
});

test("rejection classifier separates native policy from TLS failures", () => {
	assert.equal(classifyUpdateRejection({ code: "download-failed", message: unlistedHostMessage(LOCAL_HTTPS_UNLISTED_HOST) }), "unlisted-host");
	assert.equal(classifyUpdateRejection({ code: "download-failed", message: HTTP_DOWNGRADE_MESSAGE }), "http-downgrade");
	assert.equal(classifyUpdateRejection({ code: "download-failed", message: "SSL handshake failed: PKIX path building failed" }), "tls-or-certificate");
	assert.equal(classifyUpdateRejection({ code: "download-failed", message: "download checksum mismatch" }), "other-policy");
	assert.equal(classifyUpdateRejection({ code: "install-permission" }), "not-policy");
	assert.equal(classifyUpdateRejection({ code: "timeout" }), "not-policy");
	assert.equal(classifyUpdateRejection({}), "not-policy");
});

test("fixture server serves the feed files, only the planned redirects, and never escapes its root", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "local-https-fixture-"));
	const log = [];
	const fixture = createFixtureServer({ root, log });
	try {
		mkdirSync(join(root, "app"), { recursive: true });
		writeFileSync(join(root, "app", "target.apk"), TARGET_BYTES);
		writeFileSync(join(root, "secret.txt"), "outside the root\n");
		fixture.setRedirects(redirectPlan({ host: LOCAL_HTTPS_HOST, unlistedHost: LOCAL_HTTPS_UNLISTED_HOST, port: 443 }));
		await fixture.listen({ port: 0, host: LOOPBACK_BIND_ADDRESS });
		t.after(() => fixture.close());

		const health = await getJson(fixture.port, HEALTH_PATH);
		assert.deepEqual(health, { status: 200, body: HEALTH_BODY });

		const target = new Promise((resolve) => {
			const request = httpRequest({ host: "127.0.0.1", port: fixture.port, path: TARGET_PATH, headers: { connection: "close" } }, (res) => {
				const chunks = [];
				res.on("data", (chunk) => chunks.push(chunk));
				res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
			});
			request.on("error", (error) => resolve({ error: error.message }));
			request.end();
		});
		const body = await target;
		assert.equal(body.status, 200);
		assert.equal(body.body.length, TARGET_BYTES.length);
		assert.deepEqual(body.body, TARGET_BYTES);

		const redirect = await new Promise((resolve) => {
			const request = httpRequest({ host: "127.0.0.1", port: fixture.port, path: REDIRECT_RELATIVE_PATH, headers: { connection: "close" } }, (res) => {
				res.resume();
				res.on("end", () => resolve({ status: res.statusCode, location: res.headers.location }));
			});
			request.on("error", (error) => resolve({ error: error.message }));
			request.end();
		});
		assert.deepEqual(redirect, { status: 302, location: "target.apk" });

		// Encoded traversal never leaves the fixture root and is not served.
		assert.equal((await getJson(fixture.port, "/%2e%2e%2fsecret.txt")).status, 404);
		assert.equal((await getJson(fixture.port, "/app/missing.apk")).status, 404);

		assert.deepEqual(
			log.map((entry) => ({ path: entry.path, status: entry.status, bytes: entry.bytes })),
			[
				{ path: HEALTH_PATH, status: 200, bytes: Buffer.byteLength(HEALTH_BODY) },
				{ path: TARGET_PATH, status: 200, bytes: TARGET_BYTES.length },
				{ path: REDIRECT_RELATIVE_PATH, status: 302, bytes: 0 },
			],
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("short-lived listener binds loopback only and proxies real 302s to the fixture", { skip: !openssl && "openssl missing" }, async (t) => {
	const root = mkdtempSync(join(tmpdir(), "local-https-listen-"));
	const serverRoot = join(root, "server");
	mkdirSync(join(serverRoot, "app"), { recursive: true });
	writeFileSync(join(serverRoot, "app", "target.apk"), TARGET_BYTES);
	const upstreamLog = [];
	const upstream = createFixtureServer({ root: serverRoot, log: upstreamLog });
	let certificate = null;
	let listener = null;
	try {
		upstream.setRedirects(
			// Port 0: the plan only has to produce the relative and hostile Locations.
			redirectPlan({ host: LOCAL_HTTPS_HOST, unlistedHost: LOCAL_HTTPS_UNLISTED_HOST, port: LOCAL_HTTPS_PORT }),
		);
		await upstream.listen({ port: 0, host: LOOPBACK_BIND_ADDRESS });
		t.after(() => upstream.close());

		certificate = generateTestCertificate({ dir: join(root, "certs"), host: LOCAL_HTTPS_HOST, days: 1 });
		const requestLog = [];
		listener = await startLocalHttps({
			targetPort: upstream.port,
			port: 0,
			host: LOCAL_HTTPS_HOST,
			certificate,
			requestLog,
		});
		t.after(async () => {
			if (listener) await listener.close();
		});

		assert.equal(listener.bindAddress, LOOPBACK_BIND_ADDRESS);
		assert.deepEqual(listener.bound.address, LOOPBACK_BIND_ADDRESS);
		assert.notEqual(listener.bound.address, "0.0.0.0");
		assert.notEqual(listener.bound.address, "::");
		assert.ok(listener.port > 0);
		assert.equal(listener.url, `https://${LOCAL_HTTPS_HOST}:${listener.port}`);

		const health = await httpsGet({ port: listener.port, ca: certificate.caPem, path: HEALTH_PATH });
		assert.equal(health.status, 200);
		assert.equal(health.body.toString("utf8"), HEALTH_BODY);
		assert.equal(health.authorized, true);
		assert.match(String(health.protocol), /^TLSv1\.[23]$/);

		const redirect = await httpsGet({ port: listener.port, ca: certificate.caPem, path: REDIRECT_RELATIVE_PATH });
		assert.equal(redirect.status, 302);
		assert.equal(redirect.headers.location, "target.apk");

		const target = await httpsGet({ port: listener.port, ca: certificate.caPem, path: TARGET_PATH });
		assert.equal(target.status, 200);
		assert.equal(target.body.length, TARGET_BYTES.length);
		assert.deepEqual(target.body, TARGET_BYTES);

		assert.deepEqual(
			requestLog.map((entry) => ({ path: entry.path, status: entry.status, bytes: entry.bytes, host: entry.host })),
			[
				{ path: HEALTH_PATH, status: 200, bytes: Buffer.byteLength(HEALTH_BODY), host: LOCAL_HTTPS_HOST },
				{ path: REDIRECT_RELATIVE_PATH, status: 302, bytes: 0, host: LOCAL_HTTPS_HOST },
				{ path: TARGET_PATH, status: 200, bytes: TARGET_BYTES.length, host: LOCAL_HTTPS_HOST },
			],
		);
		// The fixture only ever saw the allowed host: the redirect chain is same-origin.
		assert.ok(upstreamLog.every((entry) => entry.host === LOCAL_HTTPS_HOST));

		// An untrusted client must fail: the trust comes from the test CA, not from disabling checks.
		const untrusted = await httpsGet({ port: listener.port, ca: undefined, path: HEALTH_PATH });
		assert.match(String(untrusted.error), /SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_SIGNATURE_FAILURE|DEPTH_ZERO_SELF_SIGNED_CERT/);

		// The certificate identity is the AVD-facing name, so the adversarial host cannot handshake.
		const wrongName = await httpsGet({
			port: listener.port,
			ca: certificate.caPem,
			path: HEALTH_PATH,
			servername: LOCAL_HTTPS_UNLISTED_HOST,
		});
		assert.match(String(wrongName.error), /ERR_TLS_CERT_ALTNAME_INVALID/);
		assert.equal(requestLog.length, 3);
	} finally {
		if (listener) await listener.close();
		if (certificate) removeTestCertificate(certificate);
		await upstream.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("a wildcard bind is refused before any socket is opened", { skip: !openssl && "openssl missing" }, async () => {
	const root = mkdtempSync(join(tmpdir(), "local-https-wildcard-"));
	try {
		const certificate = generateTestCertificate({ dir: join(root, "certs"), host: LOCAL_HTTPS_HOST, days: 1 });
		await assert.rejects(startLocalHttps({ targetPort: 1, port: 0, host: LOCAL_HTTPS_HOST, bindAddress: "0.0.0.0", certificate }), (error) => {
			assert.match(error.message, /must bind 127\.0\.0\.1/);
			assert.match(error.message, /refusing to bind 0\.0\.0\.0/);
			return true;
		});
		removeTestCertificate(certificate);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("LocalHttpsBindError reports the address that was actually bound", () => {
	const error = new LocalHttpsBindError(LOOPBACK_BIND_ADDRESS, { address: "0.0.0.0", port: LOCAL_HTTPS_PORT, family: "IPv4" });
	assert.equal(error.name, "LocalHttpsBindError");
	assert.equal(error.expected, LOOPBACK_BIND_ADDRESS);
	assert.deepEqual(error.actual, { address: "0.0.0.0", port: LOCAL_HTTPS_PORT, family: "IPv4" });
	assert.match(error.message, /bound 0\.0\.0\.0:443 instead of 127\.0\.0\.1/);
	assert.match(error.message, /refusing a wildcard or non-loopback bind/);
});

test("a taken port fails immediately, leaves the existing listener serving, and removes no keys", { skip: !openssl && "openssl missing" }, async () => {
	const upstream = await fixtureHttpServer();
	const root = mkdtempSync(join(tmpdir(), "local-https-busy-"));
	let occupant = null;
	let certificate = null;
	try {
		// Occupy an ephemeral port and prove the conflict path without depending on 443.
		occupant = await fixtureHttpServer("occupant\n");
		const port = occupant.address().port;
		certificate = generateTestCertificate({ dir: join(root, "certs"), host: LOCAL_HTTPS_HOST, days: 1 });
		const startedAt = Date.now();
		await assert.rejects(startLocalHttps({ targetPort: upstream.address().port, port, host: LOCAL_HTTPS_HOST, certificate }), (error) => {
			assert.ok(error instanceof LocalHttpsPortError, `expected LocalHttpsPortError, got ${error}`);
			assert.equal(error.code, "EADDRINUSE");
			assert.equal(error.port, port);
			assert.match(error.message, /refusing to share, replace or kill an existing listener/);
			return true;
		});
		assert.ok(Date.now() - startedAt < 5000, "port conflict must fail fast");
		// The occupant is untouched: no kill, no rebind.
		assert.deepEqual(await getJson(port, HEALTH_PATH), { status: 200, body: "occupant\n" });
		// The caller removes the CA only after the failure (startLocalHttps never deletes keys).
		assert.equal(existsSync(certificate.caKeyPath), true);
		removeTestCertificate(certificate);
		assert.equal(existsSync(certificate.caKeyPath), false);
	} finally {
		for (const server of [occupant, upstream]) {
			if (!server) continue;
			server.closeAllConnections?.();
			await new Promise((resolve) => server.close(() => resolve()));
		}
		rmSync(root, { recursive: true, force: true });
	}
});

// --- APK needle scanner: the acceptance run proves the clean target before trusting the CA ----

function crc32(buffer) {
	let crc = 0xffffffff;
	for (const byte of buffer) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit += 1) {
			crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(members) {
	const chunks = [];
	const central = [];
	let offset = 0;
	for (const member of members) {
		const name = Buffer.from(member.name, "utf8");
		const data = member.data;
		const payload = member.method === 8 ? deflateRawSync(data) : data;
		const crc = crc32(data);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0, 6);
		local.writeUInt16LE(member.method, 8);
		local.writeUInt16LE(0, 10);
		local.writeUInt16LE(0, 12);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(payload.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(name.length, 26);
		local.writeUInt16LE(0, 28);
		chunks.push(local, name, payload);
		const header = Buffer.alloc(46);
		header.writeUInt32LE(0x02014b50, 0);
		header.writeUInt16LE(20, 4);
		header.writeUInt16LE(20, 6);
		header.writeUInt16LE(0, 8);
		header.writeUInt16LE(member.method, 10);
		header.writeUInt16LE(0, 12);
		header.writeUInt16LE(0, 14);
		header.writeUInt32LE(crc, 16);
		header.writeUInt32LE(payload.length, 20);
		header.writeUInt32LE(data.length, 24);
		header.writeUInt16LE(name.length, 28);
		header.writeUInt16LE(0, 30);
		header.writeUInt16LE(0, 32);
		header.writeUInt16LE(0, 34);
		header.writeUInt16LE(0, 36);
		header.writeUInt32LE(0, 38);
		header.writeUInt32LE(offset, 42);
		central.push(header, name);
		offset += local.length + name.length + payload.length;
	}
	const directory = Buffer.concat(central);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(members.length, 8);
	eocd.writeUInt16LE(members.length, 10);
	eocd.writeUInt32LE(directory.length, 12);
	eocd.writeUInt32LE(offset, 16);
	return Buffer.concat([...chunks, directory, eocd]);
}

test("APK scanner reads names and both compression methods, and reports what it cannot read", () => {
	const root = mkdtempSync(join(tmpdir(), "local-https-zip-"));
	try {
		const pemBody = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA" + "A".repeat(32);
		const apk = join(root, "scan.apk");
		writeFileSync(
			apk,
			buildZip([
				{
					name: "res/raw/pideck_local_https_ca.pem",
					method: 0,
					data: Buffer.from(`-----BEGIN CERTIFICATE-----\n${pemBody}\n-----END CERTIFICATE-----\n`),
				},
				{
					name: "assets/public/index.html",
					method: 8,
					data: Buffer.from(`<script>const feed = "https://${LOCAL_HTTPS_HOST}/pideck-mobile-update.json"</script>`),
				},
				{
					name: "res/raw/opaque.bin",
					method: 12,
					data: Buffer.from("not readable here"),
				},
			]),
		);

		const entries = readZipEntries(apk);
		assert.deepEqual(
			entries.map((entry) => entry.name),
			["res/raw/pideck_local_https_ca.pem", "assets/public/index.html", "res/raw/opaque.bin"],
		);
		assert.equal(entries[0].content.toString("utf8").includes(pemBody), true);
		assert.equal(entries[1].content.toString("utf8").includes(LOCAL_HTTPS_HOST), true);
		assert.equal(entries[2].content, null);
		assert.equal(entries[2].skipped, "unsupported compression method 12");

		const dirty = scanApkForNeedles(apk, [
			{ label: "source-host", value: LOCAL_HTTPS_HOST },
			{ label: "test-ca-resource", value: "pideck_local_https_ca" },
			{ label: "test-ca-pem-body", value: pemBody },
			{ label: "unlisted-host", value: LOCAL_HTTPS_UNLISTED_HOST },
		]);
		assert.deepEqual(dirty.hits.map((hit) => `${hit.label}@${hit.entry}:${hit.where}`).sort(), [`source-host@assets/public/index.html:content`, `test-ca-pem-body@res/raw/pideck_local_https_ca.pem:content`, `test-ca-resource@res/raw/pideck_local_https_ca.pem:name`]);
		assert.deepEqual(
			dirty.skipped.map((entry) => entry.entry),
			["res/raw/opaque.bin"],
		);

		const clean = scanApkForNeedles(apk, [{ label: "unlisted-host", value: LOCAL_HTTPS_UNLISTED_HOST }]);
		assert.deepEqual(clean.hits, []);
		assert.throws(
			() => scanApkForNeedles(apk, [{ label: "empty", value: "" }]),
			(error) => /scanApkForNeedles needs a label and a value per needle/.test(error.message),
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
