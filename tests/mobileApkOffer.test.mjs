import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const offerModule = loadTsCommonJs("src/main/web/mobileApkOffer.ts");
const urlModule = loadTsCommonJs("src/renderer/src/components/app/settings/mobileApkUrl.ts");
const { MobileApkOffer, readOfficialMobileApk, readOfficialMobileCatalog, apkMirrorUrls, MOBILE_APK_MANIFEST_URL, MOBILE_APK_MANIFEST_URLS, MOBILE_APK_DOWNLOAD_PATH } = offerModule;
const { browserAccessLink, mobileApkDownloadUrl } = urlModule;

const version = "1.2.3";
const body = Buffer.from("pideck-mobile-apk");
const sha256 = createHash("sha256").update(body).digest("hex");
const apkUrl = `https://github.com/ayuayue/PiDeck/releases/download/mobile-v${version}/PiDeck-Mobile-${version}.apk`;

function manifest(overrides = {}) {
	return {
		schema: 1,
		appId: "com.pideck.mobile",
		channel: "stable",
		android: { versionName: version, url: apkUrl, sha256, size: body.length, ...overrides },
	};
}

function response(url, bytes, ok = true) {
	return { ok, status: ok ? 200 : 500, url, arrayBuffer: async () => Uint8Array.from(bytes).buffer };
}

const plain = (value) => JSON.parse(JSON.stringify(value));

test("official manifest only accepts the immutable mobile-v package", () => {
	assert.deepEqual(plain(readOfficialMobileApk(manifest())), { version, url: apkUrl, sha256, size: body.length });
	assert.equal(readOfficialMobileApk(manifest({ url: "https://evil.example/PiDeck-Mobile-1.2.3.apk" })), null);
	assert.equal(readOfficialMobileApk(manifest({ sha256: "not-a-sha256" })), null);
	assert.equal(readOfficialMobileApk({ ...manifest(), appId: "other.app" }), null);
});

test("prepare streams the official package and ignores a caller-supplied url", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-mobile-apk-"));
	const seen = [];
	const manifestUrl = MOBILE_APK_MANIFEST_URLS[0];
	const packageUrl = apkMirrorUrls(apkUrl)[0];
	assert.equal(manifestUrl.startsWith("https://atomgit.com/"), true);
	assert.equal(packageUrl.startsWith("https://atomgit.com/"), true);
	const offer = new MobileApkOffer(dir, async (url) => {
		seen.push(url);
		if (url === manifestUrl) return response(url, Buffer.from(JSON.stringify(manifest())));
		if (url === packageUrl) return response("https://file.atomgit.com/apk", body);
		throw new Error(`unexpected ${url}`);
	});
	try {
		const info = await offer.prepare();
		assert.deepEqual(plain(info), { ready: true, version });
		assert.deepEqual(seen, [manifestUrl, packageUrl]);
		assert.equal(seen.includes(MOBILE_APK_MANIFEST_URL), false);
		assert.equal(seen.includes(apkUrl), false);
		assert.equal(await readFile(join(dir, "current.apk"), "utf8"), body.toString());
		await offer.prepare();
		assert.deepEqual(seen, [manifestUrl, packageUrl, manifestUrl]);
		const headers = {};
		const head = {
			writeHead(_status, value) {
				Object.assign(headers, value);
			},
			end() {},
			on() {},
		};
		assert.equal(offer.serve(head, true), true);
		assert.equal(headers["content-disposition"], 'attachment; filename="PiDeck-Mobile.apk"');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("an AtomGit 404 falls through to gitcode, and GitHub is only the last resort", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-mobile-apk-"));
	const seen = [];
	const offer = new MobileApkOffer(dir, async (url) => {
		seen.push(url);
		if (url.startsWith("https://atomgit.com/")) return { ok: false, status: 404, url };
		if (url === "https://gitcode.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck-mobile-update.json") return response(url, Buffer.from(JSON.stringify(manifest())));
		if (url === apkMirrorUrls(apkUrl)[1]) return response("https://file.gitcode.com/apk", body);
		throw new Error(`unexpected ${url}`);
	});
	try {
		const info = await offer.prepare();
		assert.deepEqual(plain(info), { ready: true, version });
		assert.equal(seen[0].startsWith("https://atomgit.com/"), true);
		assert.equal(seen.includes(MOBILE_APK_MANIFEST_URL), false);
		assert.equal(seen.includes(apkUrl), false);
		assert.equal(await readFile(join(dir, "current.apk"), "utf8"), body.toString());
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("a checksum mismatch does not publish the package", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-mobile-apk-"));
	const offer = new MobileApkOffer(dir, async (url) => {
		if (url.endsWith(".json")) return response(url, Buffer.from(JSON.stringify(manifest())));
		return response("https://file.atomgit.com/apk", Buffer.from("tampered"));
	});
	try {
		await assert.rejects(offer.prepare(), /MOBILE_APK_CHECKSUM/);
		await assert.rejects(stat(join(dir, "current.apk")));
		assert.equal(offer.serve({ writeHead() {} }, true), false);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("scan url reuses the phone connection or the current web service", () => {
	const remote = mobileApkDownloadUrl({ remoteBaseUrl: "https://phone.example.dev/pair?token=secret" });
	assert.equal(remote, `https://phone.example.dev${MOBILE_APK_DOWNLOAD_PATH}`);
	assert.equal(mobileApkDownloadUrl({ web: { running: true, host: "127.0.0.1", port: 3210, token: "secret", requiresAuth: true, tokenExpiresAt: null } }), null);
	const lan = mobileApkDownloadUrl({
		web: { running: true, host: "0.0.0.0", port: 3210, token: "secret", requiresAuth: true, tokenExpiresAt: null },
		addresses: [{ address: "192.168.1.8", interfaceName: "Wi-Fi", cidr: null, isPrivate: true, family: "IPv4" }],
	});
	assert.equal(lan, `http://192.168.1.8:3210${MOBILE_APK_DOWNLOAD_PATH}`);
	assert.equal(lan.includes("secret"), false);
});

const lanAddresses = [{ address: "192.168.1.8", interfaceName: "Wi-Fi", cidr: null, isPrivate: true, family: "IPv4" }];
const webStatus = (overrides = {}) => ({ running: true, host: "0.0.0.0", port: 8765, token: "secret", requiresAuth: true, tokenExpiresAt: null, ...overrides });
const remoteState = (overrides = {}) => ({
	webRunning: true,
	webPort: 8765,
	webToken: "secret",
	webRequiresAuth: true,
	cloudflare: { binaryAvailable: false, binaryPath: "", running: false, starting: false, publicUrl: "", error: "" },
	tailscale: { installed: false, binaryPath: "", loggedIn: false, backendState: "", ip: "", dnsName: "", serveActive: false, serveUrl: "", error: "" },
	easytier: { installed: false, binaryPath: "", coreAvailable: false, configPresent: false, serviceInstalled: false, serviceRunning: false, running: false, ip: "", hostname: "", version: "", ipSource: "", error: "" },
	...overrides,
});

test("browser access needs a running web service and a phone-reachable address", () => {
	assert.equal(browserAccessLink({ web: webStatus({ running: false }), addresses: lanAddresses }), null);
	assert.equal(browserAccessLink({ web: webStatus({ host: "127.0.0.1" }), remote: remoteState(), addresses: lanAddresses }), null);
	const lan = browserAccessLink({ web: webStatus(), remote: remoteState(), addresses: lanAddresses });
	assert.deepEqual(plain(lan), { url: "http://192.168.1.8:8765?token=secret", via: "lan" });
	const open = browserAccessLink({ web: webStatus({ requiresAuth: false, token: "" }), remote: remoteState(), addresses: lanAddresses });
	assert.deepEqual(plain(open), { url: "http://192.168.1.8:8765", via: "lan" });
});

test("browser access prefers an active remote channel over the LAN address", () => {
	const cloudflare = browserAccessLink({
		web: webStatus(),
		remote: remoteState({ cloudflare: { binaryAvailable: true, binaryPath: "", running: true, starting: false, publicUrl: "https://abc.trycloudflare.com", error: "" } }),
		addresses: lanAddresses,
	});
	assert.deepEqual(plain(cloudflare), { url: "https://abc.trycloudflare.com?token=secret", via: "cloudflare" });
	const tailscale = browserAccessLink({
		web: webStatus(),
		remote: remoteState({ tailscale: { installed: true, binaryPath: "", loggedIn: true, backendState: "Running", ip: "100.64.0.2", dnsName: "", serveActive: true, serveUrl: "https://pc.tail.ts.net", error: "" } }),
		addresses: lanAddresses,
	});
	assert.deepEqual(plain(tailscale), { url: "https://pc.tail.ts.net?token=secret", via: "tailscale" });
	const tailscaleIp = browserAccessLink({
		web: webStatus(),
		remote: remoteState({ tailscale: { installed: true, binaryPath: "", loggedIn: true, backendState: "Running", ip: "100.64.0.2", dnsName: "", serveActive: false, serveUrl: "", error: "" } }),
		addresses: lanAddresses,
	});
	assert.deepEqual(plain(tailscaleIp), { url: "http://100.64.0.2:8765?token=secret", via: "tailscale" });
	const easytier = browserAccessLink({
		web: webStatus(),
		remote: remoteState({ easytier: { ...remoteState().easytier, running: true, ip: "10.126.126.1" } }),
		addresses: lanAddresses,
	});
	assert.deepEqual(plain(easytier), { url: "http://10.126.126.1:8765?token=secret", via: "easytier" });
});

test("catalog reads the official manifest without downloading an apk", async () => {
	const seen = [];
	const offer = new MobileApkOffer("/missing", async (url) => {
		seen.push(url);
		return response(
			url,
			Buffer.from(
				JSON.stringify({
					...manifest(),
					ios: { versionName: "1.2.3", route: "app-store", url: "https://apps.apple.com/app/id123" },
				}),
			),
		);
	});
	const info = await offer.catalog();
	assert.equal(info.ready, false);
	assert.deepEqual(plain(info.catalog), {
		android: { version },
		ios: { version, route: "app-store", url: "https://apps.apple.com/app/id123" },
	});
	assert.equal(
		seen.some((url) => url.endsWith(".apk")),
		false,
	);
	assert.equal(
		seen.every((url) => url.endsWith(".json")),
		true,
	);
});

test("catalog keeps a store link and drops anything else", () => {
	const evil = readOfficialMobileCatalog({
		...manifest(),
		ios: { versionName: version, route: "app-store", url: "https://evil.example/app" },
	});
	assert.deepEqual(plain(evil), { android: { version } });
	const flight = readOfficialMobileCatalog({
		schema: 1,
		appId: "com.pideck.mobile",
		channel: "stable",
		ios: { versionName: version, route: "test-flight", url: "https://testflight.apple.com/join/Ab12Cd34" },
	});
	assert.deepEqual(plain(flight), { ios: { version, route: "test-flight", url: "https://testflight.apple.com/join/Ab12Cd34" } });
	assert.equal(readOfficialMobileCatalog({ schema: 1, appId: "other.app", channel: "stable" }), null);
});

test("opening phone settings does not fetch or download a package", async () => {
	const source = await readFile(new URL("../src/renderer/src/components/app/settings/MobileApkInstall.tsx", import.meta.url), "utf8");
	const mount = source.slice(source.indexOf("useEffect("), source.indexOf("const url ="));
	assert.doesNotMatch(mount, /action: "prepare"/);
	assert.doesNotMatch(mount, /action: "catalog"/);
	assert.match(source, /action: "catalog"/);
	const ipc = await readFile(new URL("../src/main/ipc/mobileHostIpc.ts", import.meta.url), "utf8");
	assert.match(ipc, /input\.action === "catalog"/);
});
