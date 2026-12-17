// tests/mobileCapacitorUpdate.test.mjs
// 手机自动更新：清单校验、拉取重试、原生桥、文案、发布清单工具与组件结构。
// 只读生产代码，不改 mobile-capacitor/src/main.tsx、native.ts 之外的共享词典。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const UPDATES = "mobile-capacitor/src/updates";
const TOOL = `${UPDATES}/tools/makeUpdateManifest.mjs`;
const ANDROID_PLUGIN = "mobile-capacitor/android/app/src/main/java/com/pideck/mobile/AppUpdaterPlugin.java";
const IOS_PLUGIN = "mobile-capacitor/ios/App/App/AppUpdaterPlugin.swift";
const FILE_PATHS = "mobile-capacitor/android/app/src/main/res/xml/file_paths.xml";
const APK_URL = "https://github.com/ayuayue/PiDeck/releases/download/v1.0.5/PiDeck-mobile-1.0.5.apk";
const SHA = "a".repeat(64);

function loadVersion() {
	return loadTsCommonJs(`${UPDATES}/version.ts`);
}

function loadConfig(options) {
	return loadTsCommonJs(`${UPDATES}/config.ts`, options);
}

function loadManifest() {
	return loadTsCommonJs(`${UPDATES}/manifest.ts`);
}

function androidManifest(overrides = {}) {
	return {
		schema: 1,
		appId: "com.pideck.mobile",
		android: {
			versionName: "1.0.5",
			versionCode: 6,
			url: APK_URL,
			sha256: SHA,
			size: 1024,
			...overrides.android,
		},
		...overrides.root,
	};
}

function androidContext(config, overrides = {}) {
	return {
		appId: "com.pideck.mobile",
		platform: "android",
		currentVersionName: "1.0.4",
		currentVersionCode: 5,
		trustedHosts: config.DEFAULT_TRUSTED_HOSTS,
		...overrides,
	};
}

function plain(value) {
	return JSON.parse(JSON.stringify(value));
}

function jsonResponse(body, status = 200) {
	const text = typeof body === "string" ? body : JSON.stringify(body);
	return { status, ok: status >= 200 && status < 300, text: async () => text };
}

function loadClient(options) {
	return loadTsCommonJs(`${UPDATES}/client.ts`, options);
}

function loadCopy() {
	return loadTsCommonJs(`${UPDATES}/copy.ts`);
}

function loadNative(options) {
	return loadTsCommonJs(`${UPDATES}/native.ts`, options);
}

function loadNativeFeed(httpGet) {
	return loadTsCommonJs("mobile-capacitor/src/updateFeed.ts", {
		stubs: { "@capacitor/core": { CapacitorHttp: { get: httpGet } } },
	}).nativeFeed(["github.com", "release-assets.githubusercontent.com"]);
}

function capacitorStub({ platform = "android", native = true, info, download, openStore } = {}) {
	return {
		Capacitor: {
			getPlatform: () => platform,
			isNativePlatform: () => native,
		},
		registerPlugin: () => ({
			getInfo: info ?? (async () => ({ platform: "android", appId: "com.pideck.mobile", versionName: "1.0.4", versionCode: 5 })),
			downloadAndInstall: download ?? (async () => ({ status: "installer-opened" })),
			openStore: openStore ?? (async () => ({ opened: true })),
			openInstallSettings: async () => undefined,
			addListener: async () => ({ remove: async () => undefined }),
		}),
	};
}

test("版本比较按段做数字比较，1.0.10 高于 1.0.9", () => {
	const { compareVersions, isDottedVersion } = loadVersion();
	assert.ok(compareVersions("1.0.10", "1.0.9") > 0);
	assert.ok(compareVersions("2.0.0", "1.9.9") > 0);
	assert.equal(compareVersions("1.0", "1.0.0"), 0);
	assert.ok(compareVersions("1.0.3", "1.0.4") < 0);
	assert.equal(isDottedVersion("1.0.4"), true);
	assert.equal(isDottedVersion("1"), true);
	assert.equal(isDottedVersion("1.0.4-beta"), false);
	assert.equal(isDottedVersion("v1.0.4"), false);
});

test("更新源只接受可信主机的 HTTPS 地址", () => {
	const config = loadConfig();
	assert.ok(config.parseTrustedUrl("https://github.com/ayuayue/PiDeck/releases", config.DEFAULT_TRUSTED_HOSTS));
	assert.equal(config.parseTrustedUrl("http://github.com/ayuayue/PiDeck", config.DEFAULT_TRUSTED_HOSTS), null);
	assert.equal(config.parseTrustedUrl("https://token@github.com/x", config.DEFAULT_TRUSTED_HOSTS), null);
	assert.equal(config.parseTrustedUrl("https://github.com:8443/x", config.DEFAULT_TRUSTED_HOSTS), null);
	assert.equal(config.parseTrustedUrl("https://evil.example.com/x", config.DEFAULT_TRUSTED_HOSTS), null);
	assert.equal(config.parseTrustedUrl("not a url", config.DEFAULT_TRUSTED_HOSTS), null);
});

test("未配置更新源时回落到默认源；自定义源必须过白名单", () => {
	const config = loadConfig();
	const fallback = config.buildUpdateFeed();
	assert.equal(fallback.manifestUrl, config.DEFAULT_UPDATE_MANIFEST);
	assert.ok(fallback.trustedHosts.includes("github.com"));

	const custom = config.buildUpdateFeed({
		manifestUrl: "https://updates.example.com/pideck.json",
		extraHosts: ["updates.example.com"],
	});
	assert.equal(custom.manifestUrl, "https://updates.example.com/pideck.json");
	assert.ok(custom.trustedHosts.includes("updates.example.com"));

	assert.throws(
		() => config.buildUpdateFeed({ manifestUrl: "http://github.com/pideck.json" }),
		(error) => error.name === "UpdateFeedError",
	);
});

test("Android 清单：版本、大小与 SHA-256 达标才给出可安装发布", () => {
	const config = loadConfig();
	const { selectRelease } = loadManifest();
	const ctx = androidContext(config);

	const selection = selectRelease(androidManifest(), ctx);
	assert.equal(selection.ok, true);
	if (!selection.ok) return;
	assert.equal(selection.available, true);
	if (!selection.available) return;
	assert.equal(selection.release.versionCode, 6);
	assert.equal(selection.release.sha256, SHA);
	assert.equal(selection.release.size, 1024);
	assert.equal(selection.release.url, APK_URL);

	const uppercase = selectRelease(androidManifest({ android: { sha256: "A".repeat(64) } }), ctx);
	assert.equal(uppercase.ok && uppercase.available && uppercase.release.sha256, SHA);
});

test("Android 清单：同版本、降级、越界尺寸与非可信 URL 一律拒绝", () => {
	const config = loadConfig();
	const { selectRelease } = loadManifest();
	const ctx = androidContext(config);
	const reasonOf = (manifest) => {
		const selection = selectRelease(manifest, ctx);
		return selection.ok ? (selection.available ? "available" : "same") : selection.reason;
	};

	assert.equal(reasonOf(androidManifest({ android: { versionCode: 5 } })), "same");
	assert.equal(reasonOf(androidManifest({ android: { versionCode: 4 } })), "downgrade");
	assert.equal(reasonOf(androidManifest({ android: { versionName: "1.0.3" } })), "downgrade");
	assert.equal(reasonOf(androidManifest({ android: { url: "http://github.com/x.apk" } })), "url");
	assert.equal(reasonOf(androidManifest({ android: { sha256: "abc" } })), "sha256");
	assert.equal(reasonOf(androidManifest({ android: { size: 0 } })), "size");
	assert.equal(reasonOf(androidManifest({ android: { size: 301 * 1024 * 1024 } })), "size");
	assert.equal(reasonOf(androidManifest({ android: { versionCode: 2_100_000_001 } })), "version");
	assert.equal(reasonOf(androidManifest({ root: { appId: "com.example.other" } })), "app-id");
	assert.equal(reasonOf(androidManifest({ root: { schema: 2 } })), "schema");

	const missing = selectRelease({ schema: 1, appId: "com.pideck.mobile" }, ctx);
	assert.deepEqual(plain(missing), { ok: true, available: false });

	// Android caps versionCode at 2,100,000,000; anything above cannot be installed.
	const max = selectRelease(androidManifest({ android: { versionCode: 2_100_000_000 } }), ctx);
	assert.equal(max.ok && max.available && max.release.versionCode, 2_100_000_000);
});

test("iOS 只接受 App Store / TestFlight 的合法入口", () => {
	const config = loadConfig();
	const { selectRelease, isIosStoreUrl } = loadManifest();
	const ctx = androidContext(config, {
		platform: "ios",
		currentVersionName: "1.0.0",
		currentVersionCode: 1,
	});
	const ios = (overrides = {}) => ({
		schema: 1,
		appId: "com.pideck.mobile",
		ios: {
			versionName: "1.0.4",
			build: 2,
			route: "app-store",
			url: "https://apps.apple.com/app/id123456789",
			...overrides,
		},
	});

	const selection = selectRelease(ios(), ctx);
	assert.equal(selection.ok, true);
	if (selection.ok && selection.available) {
		assert.equal(selection.release.route, "app-store");
		assert.equal(selection.release.versionCode, 2);
	}

	const same = selectRelease(ios({ versionName: "1.0.0", build: 1 }), ctx);
	assert.deepEqual(plain(same), { ok: true, available: false });
	assert.equal(selectRelease(ios({ versionName: "0.9.9" }), ctx).reason, "downgrade");
	// 可信主机不是 Apple 也不合法：iOS 不能指向 APK 站。
	assert.equal(selectRelease(ios({ url: APK_URL }), ctx).reason, "url");
	assert.equal(selectRelease(ios({ route: "test-flight", url: "https://apps.apple.com/app/id1" }), ctx).reason, "url");
	assert.equal(selectRelease(ios({ route: "sideload" }), ctx).reason, "schema");

	assert.equal(isIosStoreUrl("https://apps.apple.com/app/id1", "app-store"), true);
	assert.equal(isIosStoreUrl("https://itunes.apple.com/app/id1", "app-store"), true);
	assert.equal(isIosStoreUrl("https://testflight.apple.com/join/abc", "test-flight"), true);
	assert.equal(isIosStoreUrl("https://testflight.apple.com/join/abc", "app-store"), false);
	assert.equal(isIosStoreUrl("https://github.com/x.apk", "app-store"), false);
});

test("更新说明按界面语言挑选，回退英文再回退首条", () => {
	const { releaseNotesFor } = loadManifest();
	const notes = { "zh-TW": "台灣", "en-US": "English", "ja-JP": "日本語" };
	assert.equal(releaseNotesFor(notes, "zh-TW"), "台灣");
	// 同语言不同地区：zh-CN 先用 zh-TW 的说明，而不是跳到英文。
	assert.equal(releaseNotesFor(notes, "zh-CN"), "台灣");
	assert.equal(releaseNotesFor({ "en-US": "English", "ja-JP": "日本語" }, "de-DE"), "English");
	assert.equal(releaseNotesFor({ "ja-JP": "日本語" }, "fr-FR"), "日本語");
	assert.equal(releaseNotesFor("  单行说明  ", "zh-CN"), "单行说明");
	assert.equal(releaseNotesFor(undefined, "zh-CN"), null);
});

test("检查更新：404 如实报告未发布且不重试", async () => {
	const config = loadConfig();
	const { checkForUpdate } = loadClient();
	let calls = 0;
	const sleep = async () => {
		throw new Error("404 不应重试");
	};
	const outcome = await checkForUpdate({
		feed: config.buildUpdateFeed(),
		info: { platform: "android", appId: "com.pideck.mobile", versionName: "1.0.4", versionCode: 5 },
		fetchImpl: async () => {
			calls += 1;
			return jsonResponse("", 404);
		},
		sleep,
		now: 42,
	});
	assert.deepEqual(plain(outcome), { kind: "unpublished", checkedAt: 42 });
	assert.equal(calls, config.DEFAULT_UPDATE_MANIFEST_URLS.length);
});

test("检查更新：一个镜像 404 时继续下一个，不把瞬时失败当成未发布", async () => {
	const config = loadConfig();
	const { checkForUpdate } = loadClient();
	const payload = androidManifest();
	const seen = [];
	const outcome = await checkForUpdate({
		feed: config.buildUpdateFeed(),
		info: { platform: "android", appId: "com.pideck.mobile", versionName: "1.0.4", versionCode: 5 },
		fetchImpl: async (url) => {
			seen.push(url);
			if (url === config.DEFAULT_UPDATE_MANIFEST_URLS[0]) return jsonResponse("", 404);
			return jsonResponse(payload);
		},
		sleep: async () => {
			throw new Error("404 后换镜像不应等待");
		},
		now: 8,
	});
	assert.equal(outcome.kind, "available");
	assert.equal(config.DEFAULT_UPDATE_MANIFEST_URLS[0].startsWith("https://atomgit.com/"), true);
	assert.equal(config.releaseDownloadUrls(APK_URL)[0].startsWith("https://atomgit.com/"), true);
	assert.deepEqual(seen, [config.DEFAULT_UPDATE_MANIFEST_URLS[0], config.DEFAULT_UPDATE_MANIFEST_URLS[1]]);
});

test("检查更新：瞬时 503 会重试，成功后返回可用发布", async () => {
	const config = loadConfig();
	const { checkForUpdate } = loadClient();
	const payload = androidManifest();
	let calls = 0;
	const waits = [];
	const outcome = await checkForUpdate({
		feed: config.buildUpdateFeed(),
		info: { platform: "android", appId: "com.pideck.mobile", versionName: "1.0.4", versionCode: 5 },
		fetchImpl: async () => {
			calls += 1;
			return calls === 1 ? jsonResponse("", 503) : jsonResponse(payload);
		},
		sleep: async (ms) => {
			waits.push(ms);
		},
		now: 7,
	});
	assert.equal(calls, 2);
	assert.deepEqual(waits, [600]);
	assert.equal(outcome.kind, "available");
	if (outcome.kind === "available") assert.equal(outcome.release.versionCode, 6);
});

test("检查更新：连续失败报 unreachable，坏清单报 invalid", async () => {
	const config = loadConfig();
	const { checkForUpdate } = loadClient();
	const info = { platform: "android", appId: "com.pideck.mobile", versionName: "1.0.4", versionCode: 5 };
	const feed = config.buildUpdateFeed();

	const unreachable = await checkForUpdate({
		feed,
		info,
		fetchImpl: async () => jsonResponse("", 500),
		sleep: async () => undefined,
		attempts: 3,
		now: 1,
	});
	assert.equal(unreachable.kind, "unreachable");
	if (unreachable.kind === "unreachable") assert.equal(unreachable.message, "http-500");

	const invalidJson = await checkForUpdate({
		feed,
		info,
		fetchImpl: async () => jsonResponse("{"),
		now: 2,
	});
	assert.deepEqual(plain(invalidJson), { kind: "invalid", checkedAt: 2, reason: "schema" });

	const tooLarge = await checkForUpdate({
		feed,
		info,
		fetchImpl: async () => jsonResponse("x".repeat(config.MAX_MANIFEST_BYTES + 1)),
		now: 3,
	});
	assert.deepEqual(plain(tooLarge), { kind: "invalid", checkedAt: 3, reason: "schema" });

	const untrusted = await checkForUpdate({
		feed,
		info,
		fetchImpl: async () => jsonResponse(androidManifest({ android: { url: "https://evil.example.com/x.apk" } })),
		now: 4,
	});
	assert.equal(untrusted.kind, "invalid");
	if (untrusted.kind === "invalid") assert.equal(untrusted.reason, "url");
});

test("检查更新：已中止的请求不再发网络调用", async () => {
	const config = loadConfig();
	const { checkForUpdate } = loadClient();
	const controller = new AbortController();
	controller.abort();
	let calls = 0;
	const outcome = await checkForUpdate({
		feed: config.buildUpdateFeed(),
		info: { platform: "android", appId: "com.pideck.mobile", versionName: "1.0.4", versionCode: 5 },
		fetchImpl: async () => {
			calls += 1;
			return jsonResponse({});
		},
		signal: controller.signal,
		now: 9,
	});
	assert.equal(calls, 0);
	assert.deepEqual(plain(outcome), { kind: "unreachable", checkedAt: 9, message: "aborted" });
});

test("检查更新：桌面/无源直接说不支持、无更新源", async () => {
	const config = loadConfig();
	const { checkForUpdate } = loadClient();
	const desktop = await checkForUpdate({
		feed: config.buildUpdateFeed(),
		info: { platform: "web", appId: "com.pideck.mobile", versionName: "1.0.4", versionCode: 5 },
	});
	assert.deepEqual(plain(desktop), { kind: "unsupported" });

	const noSource = await checkForUpdate({
		feed: { manifestUrl: "", trustedHosts: config.DEFAULT_TRUSTED_HOSTS },
		info: { platform: "android", appId: "com.pideck.mobile", versionName: "1.0.4", versionCode: 5 },
	});
	assert.deepEqual(plain(noSource), { kind: "no-source" });
});

test("三语文案键一致，占位符都替换，错误码有对应文案", () => {
	const copy = loadCopy();
	const keys = copy.UPDATE_COPY_KEYS;
	assert.ok(keys.length > 30);
	for (const locale of ["zh-CN", "zh-TW", "en-US"]) {
		const t = copy.updateCopy(locale);
		for (const key of keys) {
			const text = t(key, { version: "9.9.9", code: "9", percent: 7, size: "1 MB", total: "2 MB", time: "12:00", name: "x" });
			assert.ok(text.length > 0, `${locale} ${key} 为空`);
			assert.equal(/\{\w+\}/.test(text), false, `${locale} ${key} 有未替换占位符 ${text}`);
			assert.notEqual(text, key, `${locale} ${key} 落回键名`);
		}
	}
	assert.notEqual(copy.updateCopy("zh-TW")("title"), copy.updateCopy("zh-CN")("title"));
	assert.equal(copy.updateErrorCopyKey("download-checksum"), "checksumMismatch");
	assert.equal(copy.updateErrorCopyKey("version-mismatch"), "versionMismatch");
	assert.equal(copy.updateErrorCopyKey("signature-mismatch"), "signatureMismatch");
	assert.equal(copy.updateErrorCopyKey(undefined), "downloadFailed");
});

test("界面语言识别：繁体地区优先 zh-TW，其余英文回落 en-US", () => {
	const { detectUpdateLocale } = loadCopy();
	assert.equal(detectUpdateLocale("zh-TW", "en-US"), "zh-TW");
	assert.equal(detectUpdateLocale("zh-HK", null), "zh-TW");
	assert.equal(detectUpdateLocale("zh-CN", "zh-TW"), "zh-CN");
	assert.equal(detectUpdateLocale(null, "zh_CN"), "zh-CN");
	assert.equal(detectUpdateLocale("", "en-GB"), "en-US");
	assert.equal(detectUpdateLocale(undefined, undefined), "en-US");
});

test("自动下载偏好默认关闭，写入后可读回", () => {
	const store = new Map();
	const window = {
		localStorage: {
			getItem: (key) => (store.has(key) ? store.get(key) : null),
			setItem: (key, value) => store.set(key, value),
		},
	};
	const settings = loadTsCommonJs(`${UPDATES}/settings.ts`, { globals: { window } });
	assert.equal(settings.readAutoDownload(), false);
	settings.writeAutoDownload(true);
	assert.equal(settings.readAutoDownload(), true);
	settings.writeAutoDownload(false);
	assert.equal(settings.readAutoDownload(), false);

	const blocked = loadTsCommonJs(`${UPDATES}/settings.ts`, {
		globals: {
			window: {
				localStorage: {
					getItem: () => {
						throw new Error("blocked");
					},
					setItem: () => {
						throw new Error("blocked");
					},
				},
			},
		},
	});
	assert.equal(blocked.readAutoDownload(), false);
	assert.doesNotThrow(() => blocked.writeAutoDownload(true));
});

test("原生桥：非原生环境不冒充支持，Android 才下载", async () => {
	const web = loadNative({ stubs: { "@capacitor/core": capacitorStub({ platform: "web", native: false }) }, globals: { window: { open: () => null } } });
	assert.equal(web.updaterPlatform(), null);
	assert.equal(await web.readDeviceUpdateInfo(), null);
	await assert.rejects(web.downloadAndInstallUpdate({ platform: "android", versionName: "1.0.5", versionCode: 6, url: APK_URL, sha256: SHA, size: 1024 }), (error) => error.code === "unsupported-platform");

	let opened = null;
	const nativeWeb = loadNative({
		stubs: { "@capacitor/core": capacitorStub({ platform: "ios", native: false }) },
		globals: {
			window: {
				open: (url) => {
					opened = url;
					return null;
				},
			},
		},
	});
	await nativeWeb.openStorePage("https://apps.apple.com/app/id1", "app-store");
	assert.equal(opened, "https://apps.apple.com/app/id1");

	const android = loadNative({ stubs: { "@capacitor/core": capacitorStub() } });
	assert.equal(android.updaterPlatform(), "android");
	const info = await android.readDeviceUpdateInfo();
	assert.equal(info?.versionName, "1.0.4");
	assert.equal(info?.versionCode, 5);
	await android.downloadAndInstallUpdate({ platform: "android", versionName: "1.0.5", versionCode: 6, url: APK_URL, sha256: SHA, size: 1024 });

	const badInfo = loadNative({ stubs: { "@capacitor/core": capacitorStub({ info: async () => ({ platform: "android", appId: "com.pideck.mobile", versionName: "1.0.4", versionCode: "5" }) }) } });
	assert.equal(await badInfo.readDeviceUpdateInfo(), null);

	const closedStore = loadNative({ stubs: { "@capacitor/core": capacitorStub({ openStore: async () => ({ opened: false }) }) } });
	await assert.rejects(closedStore.openStorePage("https://apps.apple.com/app/id1", "app-store"), (error) => error.code === "store-open-failed");
});

test("原生错误码：插件返回的普通 Error 也保留 code", () => {
	const native = loadNative({ stubs: { "@capacitor/core": capacitorStub() } });
	assert.equal(native.updateErrorCode(new native.UpdateError("signature-mismatch")), "signature-mismatch");
	assert.equal(native.updateErrorCode(Object.assign(new Error("plugin"), { code: "download-checksum" })), "download-checksum");
	assert.equal(native.updateErrorCode({ code: "version-mismatch" }), "version-mismatch");
	assert.equal(native.updateErrorCode({ code: "NOT-A-CODE" }), "download-failed");
	assert.equal(native.updateErrorCode({ code: 7 }), "download-failed");
	assert.equal(native.updateErrorCode(undefined), "download-failed");
	assert.equal(native.updateErrorCode(new Error("plain"), "store-open-failed"), "store-open-failed");
});

test("iOS 商店桥：把清单选中的 route 交给原生，不让网页改写成任意链接", async () => {
	const calls = [];
	const native = loadNative({
		stubs: {
			"@capacitor/core": capacitorStub({
				platform: "ios",
				openStore: async (options) => {
					calls.push(options);
					return { opened: true };
				},
			}),
		},
	});
	await native.openStorePage("https://testflight.apple.com/join/abc", "test-flight");
	assert.deepEqual(plain(calls), [{ url: "https://testflight.apple.com/join/abc", route: "test-flight" }]);
});

test("原生桥清单拉取：禁用自动跳转，逐跳校验可信 HTTPS", async () => {
	const calls = [];
	const feed = loadNativeFeed(async (options) => {
		calls.push(options);
		return calls.length === 1 ? { status: 302, url: options.url, headers: { Location: "https://release-assets.githubusercontent.com/feed.json" }, data: "" } : { status: 200, url: options.url, headers: {}, data: '{"schema":1}' };
	});
	const response = await feed("https://github.com/ayuayue/PiDeck/releases/latest/download/pideck-mobile-update.json", {
		signal: new AbortController().signal,
		cache: "no-store",
		headers: { accept: "application/json" },
	});
	assert.equal(response.status, 200);
	assert.equal(await response.text(), '{"schema":1}');
	assert.equal(calls.length, 2);
	assert.equal(calls[0].disableRedirects, true);
	assert.equal(calls[1].url, "https://release-assets.githubusercontent.com/feed.json");
});

test("原生桥清单拉取：拒绝跳到非白名单主机、相对/缺 Location 与超长跳转链", async () => {
	const run = async (httpGet) => {
		const feed = loadNativeFeed(httpGet);
		return feed("https://github.com/x/feed.json", {
			signal: new AbortController().signal,
			cache: "no-store",
			headers: {},
		});
	};

	await assert.rejects(
		run(async (options) => ({ status: 302, url: options.url, headers: { Location: "https://evil.example.com/feed.json" }, data: "" })),
		/Invalid update source/,
	);
	await assert.rejects(
		run(async (options) => ({ status: 302, url: options.url, headers: { Location: "//evil.example.com/feed.json" }, data: "" })),
		/Invalid update source/,
	);
	await assert.rejects(
		run(async (options) => ({ status: 302, url: options.url, headers: {}, data: "" })),
		/Missing update location/,
	);

	let loops = 0;
	await assert.rejects(
		run(async (options) => {
			loops += 1;
			return { status: 307, url: options.url, headers: { Location: "https://github.com/x/feed.json" }, data: "" };
		}),
		/Too many redirects/,
	);
	assert.equal(loops, 5);
});

test("原生桥清单拉取：最终地址不可信、请求已中止与超大响应都不交给客户端", async () => {
	const feed = loadNativeFeed(async () => ({
		status: 200,
		url: "https://evil.example.com/feed.json",
		headers: {},
		data: "{}",
	}));
	await assert.rejects(feed("https://github.com/x/feed.json", { signal: new AbortController().signal, cache: "no-store", headers: {} }), /Invalid update response/);

	let calls = 0;
	const aborted = new AbortController();
	aborted.abort();
	const abortedFeed = loadNativeFeed(async () => {
		calls += 1;
		return { status: 200, url: "https://github.com/x", headers: {}, data: "{}" };
	});
	await assert.rejects(abortedFeed("https://github.com/x/feed.json", { signal: aborted.signal, cache: "no-store", headers: {} }), /Invalid update source/);
	assert.equal(calls, 0);

	const huge = loadNativeFeed(async (options) => ({
		status: 200,
		url: options.url,
		headers: {},
		data: "x".repeat(96 * 1024 + 1),
	}));
	const response = await huge("https://github.com/x/feed.json", {
		signal: new AbortController().signal,
		cache: "no-store",
		headers: {},
	});
	assert.equal(response.ok, true);
	assert.equal(await response.text(), "");
});

test("原生安装链路：手动校验每跳 HTTPS、限制跳数，FileProvider 只共享更新缓存", () => {
	const java = readFileSync(ANDROID_PLUGIN, "utf8");
	const policy = readFileSync(ANDROID_PLUGIN.replace(/AppUpdaterPlugin\.java$/, "UpdateDownloadPolicy.java"), "utf8");
	assert.match(java, /UpdateDownloadPolicy\.openFollowingRedirects\(url, allowedHosts\)/);
	assert.match(policy, /MAX_REDIRECTS = 4/);
	assert.match(policy, /hop <= MAX_REDIRECTS/);
	assert.match(policy, /setInstanceFollowRedirects\(false\)/);
	assert.doesNotMatch(java + policy, /setInstanceFollowRedirects\(true\)/);
	assert.match(policy, /validateHop\(current, allowedHosts\);\s*HttpURLConnection connection = factory\.open\(current\)/);
	assert.match(policy, /allowedHosts\.contains\(host\.toLowerCase\(Locale\.ROOT\)\)/);
	assert.match(policy, /current = resolveRedirect\(current, location\)/);
	assert.match(policy, /"https"\.equalsIgnoreCase\(url\.getProtocol\(\)\)/);
	assert.match(policy, /url\.getUserInfo\(\) != null/);
	assert.match(policy, /port != -1 && port != HTTPS_PORT/);
	assert.match(java, /FileProvider\.getUriForFile/);
	assert.match(java, /Intent\.ACTION_VIEW/);
	assert.match(java, /application\/vnd\.android\.package-archive/);
	assert.match(java, /versionCodeOf\(installed\)/);

	const paths = readFileSync(FILE_PATHS, "utf8");
	assert.match(paths, /<cache-path[^>]*path="updates\/"/);
	assert.doesNotMatch(paths, /external-path/);

	const swift = readFileSync(IOS_PLUGIN, "utf8");
	assert.match(swift, /case "app-store"/);
	assert.match(swift, /case "test-flight"/);
	assert.match(swift, /url\.user == nil/);
	assert.doesNotMatch(swift, /hasSuffix\("\.apple\.com"\)/);
});

test("UpdateControl 是命名导出，compact 与完整视图都用独立前缀和本地化文案", () => {
	const updates = loadTsCommonJs(`${UPDATES}/UpdateControl.tsx`, {
		stubs: {
			"./updates.css": {},
			"./buildEnv": { UPDATE_FEED_OVERRIDE: "", UPDATE_FEED_EXTRA_HOSTS: [] },
			"@capacitor/core": capacitorStub(),
		},
		globals: {
			document: { documentElement: { lang: "zh-TW" } },
			navigator: { language: "zh-TW" },
			window: { localStorage: { getItem: () => null, setItem: () => undefined } },
		},
	});
	assert.equal(typeof updates.UpdateControl, "function");

	const compact = renderToStaticMarkup(createElement(updates.UpdateControl, { compact: true }));
	assert.match(compact, /pideck-update--compact/);
	assert.match(compact, /pideck-update__dot/);
	assert.match(compact, /正在檢查更新/);
	assert.doesNotMatch(compact, /<section/);

	const full = renderToStaticMarkup(createElement(updates.UpdateControl));
	assert.match(full, /<section/);
	assert.match(full, /應用程式更新/);
	assert.match(full, /role="status"/);
	assert.doesNotMatch(full, /pideck-update--compact/);
});

test("发布清单工具：从 APK 计算大小与 SHA-256，生成后可被客户端校验通过", () => {
	const dir = mkdtempSync(join(tmpdir(), "pideck-update-"));
	try {
		const apkPath = join(dir, "app-release.apk");
		const manifestPath = join(dir, "pideck-mobile-update.json");
		const bytes = Buffer.alloc(8192, 7);
		writeFileSync(apkPath, bytes);
		const sha = createHash("sha256").update(bytes).digest("hex");

		const generated = spawnSync(process.execPath, [TOOL, "--apk", apkPath, "--apk-url", APK_URL, "--version-name", "1.0.5", "--version-code", "6", "--notes", "本次更新修复了若干问题。", "--lang", "zh-CN", "--out", manifestPath, "--generated-at", "2026-01-02T03:04:05.000Z"], { encoding: "utf8" });
		assert.equal(generated.status, 0, generated.stderr);

		const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
		assert.equal(manifest.android.size, bytes.length);
		assert.equal(manifest.android.sha256, sha);
		assert.equal(manifest.android.versionCode, 6);
		assert.equal(manifest.generatedAt, "2026-01-02T03:04:05.000Z");
		assert.deepEqual(manifest.android.notes, { "zh-CN": "本次更新修复了若干问题。" });

		const config = loadConfig();
		const { selectRelease } = loadManifest();
		const selection = selectRelease(manifest, androidContext(config));
		assert.equal(selection.ok && selection.available, true);

		const verified = spawnSync(process.execPath, [TOOL, "--verify", manifestPath, "--apk", apkPath], { encoding: "utf8" });
		assert.equal(verified.status, 0, verified.stderr);
		assert.match(verified.stderr, /is a valid manifest/);

		manifest.android.sha256 = "b".repeat(64);
		writeFileSync(manifestPath, JSON.stringify(manifest), "utf8");
		const tampered = spawnSync(process.execPath, [TOOL, "--verify", manifestPath, "--apk", apkPath], { encoding: "utf8" });
		assert.equal(tampered.status, 1);
		assert.match(tampered.stderr, /android\.sha256 does not match/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("发布清单工具：拒绝 http 下载源与缺失版本号", () => {
	const dir = mkdtempSync(join(tmpdir(), "pideck-update-"));
	try {
		const apkPath = join(dir, "app.apk");
		writeFileSync(apkPath, Buffer.alloc(16, 1));
		const insecure = spawnSync(process.execPath, [TOOL, "--apk", apkPath, "--apk-url", "http://github.com/x.apk", "--version-name", "1.0.5", "--version-code", "6"], { encoding: "utf8" });
		assert.equal(insecure.status, 1);
		assert.match(insecure.stderr, /HTTPS/);

		const missingVersion = spawnSync(process.execPath, [TOOL, "--apk", apkPath, "--apk-url", APK_URL], { encoding: "utf8" });
		assert.equal(missingVersion.status, 1);
		assert.match(missingVersion.stderr, /--version-name is required/);

		const oversizedCode = spawnSync(process.execPath, [TOOL, "--apk", apkPath, "--apk-url", APK_URL, "--version-name", "1.0.5", "--version-code", "2100000001"], { encoding: "utf8" });
		assert.equal(oversizedCode.status, 1);
		assert.match(oversizedCode.stderr, /at most 2100000000/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("发布清单工具：iOS 入口只接受与 route 匹配的 Apple 域名", () => {
	const run = (extra) => spawnSync(process.execPath, [TOOL, ...extra], { encoding: "utf8" });
	const base = ["--ios-version", "1.0.4", "--ios-build", "5", "--ios-route", "app-store"];

	const github = run([...base, "--store-url", "https://github.com/ayuayue/PiDeck"]);
	assert.equal(github.status, 1);
	assert.match(github.stderr, /must match --ios-route/);

	const wrongRoute = run(["--ios-version", "1.0.4", "--ios-route", "app-store", "--store-url", "https://testflight.apple.com/join/abc"]);
	assert.equal(wrongRoute.status, 1);
	assert.match(wrongRoute.stderr, /must match --ios-route/);

	const appStore = run([...base, "--store-url", "https://apps.apple.com/app/id123456789"]);
	assert.equal(appStore.status, 0, appStore.stderr);
	assert.equal(JSON.parse(appStore.stdout).ios.route, "app-store");

	const testFlight = run(["--ios-version", "1.0.4", "--ios-route", "test-flight", "--store-url", "https://testflight.apple.com/join/abc"]);
	assert.equal(testFlight.status, 0, testFlight.stderr);
	assert.equal(JSON.parse(testFlight.stdout).ios.route, "test-flight");

	const oversizedBuild = run(["--ios-version", "1.0.4", "--ios-build", "2100000001", ...base.slice(4), "--store-url", "https://apps.apple.com/app/id1"]);
	assert.equal(oversizedBuild.status, 1);
	assert.match(oversizedBuild.stderr, /--ios-build must be at most/);
});
