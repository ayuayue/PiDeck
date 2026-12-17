import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, statSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import type { MobileApkInfo, MobileInstallCatalog } from "../../shared/types/mobilePairing";
import { MOBILE_APK_DOWNLOAD_PATH } from "../../shared/types/mobilePairing";

/** 与手机更新清单同一份官方地址。不接受调用方传入的 URL。 */
export const MOBILE_APK_MANIFEST_URL = "https://github.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck-mobile-update.json";

/** 先走 AtomGit，再走 gitcode，GitHub 只作备用。latest 在两边路径不同，不能只换主机名。 */
export const MOBILE_APK_MANIFEST_URLS = [
	"https://atomgit.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck-mobile-update.json",
	"https://atomgit.com/ayuayue/PiDeck/releases/download/latest/pideck-mobile-update.json",
	"https://gitcode.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck-mobile-update.json",
	"https://gitcode.com/ayuayue/PiDeck/releases/download/latest/pideck-mobile-update.json",
	MOBILE_APK_MANIFEST_URL,
	"https://github.com/ayuayue/PiDeck/releases/latest/download/pideck-mobile-update.json",
];

const MAX_APK_BYTES = 300 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 96 * 1024;
const MANIFEST_TIMEOUT_MS = 20_000;
const APK_TIMEOUT_MS = 5 * 60_000;
const VERSION_PATTERN = /^\d{1,4}(\.\d{1,4}){0,3}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const REDIRECT_HOSTS = new Set(["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com", "atomgit.com", "gitcode.com", "file.atomgit.com", "file.gitcode.com"]);
const MIRROR_HOSTS = ["atomgit.com", "gitcode.com"];

export type MobileApkResponse = {
	ok: boolean;
	status: number;
	url: string;
	body?: ReadableStream<Uint8Array> | null;
	arrayBuffer?: () => Promise<ArrayBuffer>;
};

export type MobileApkFetcher = (url: string, init: { signal: AbortSignal }) => Promise<MobileApkResponse>;

type OfficialApk = { version: string; url: string; sha256: string; size: number };

function officialApkUrl(version: string): string {
	return `https://github.com/ayuayue/PiDeck/releases/download/mobile-v${version}/PiDeck-Mobile-${version}.apk`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 只接受清单里指向不可变 mobile-v 发布包的 Android 项。其它地址一律拒绝。 */
export function readOfficialMobileApk(raw: unknown): OfficialApk | null {
	if (!isRecord(raw) || raw.schema !== 1 || raw.appId !== "com.pideck.mobile" || raw.channel !== "stable" || !isRecord(raw.android)) return null;
	const android = raw.android;
	const version = android.versionName;
	if (typeof version !== "string" || !VERSION_PATTERN.test(version)) return null;
	if (android.url !== officialApkUrl(version)) return null;
	if (typeof android.sha256 !== "string" || !SHA256_PATTERN.test(android.sha256)) return null;
	if (typeof android.size !== "number" || !Number.isSafeInteger(android.size) || android.size <= 0 || android.size > MAX_APK_BYTES) return null;
	return { version, url: android.url, sha256: android.sha256, size: android.size };
}

const APP_STORE_HOSTS = new Set(["apps.apple.com", "itunes.apple.com"]);
const TEST_FLIGHT_HOSTS = new Set(["testflight.apple.com"]);

function isHttpsHost(raw: string, hosts: ReadonlySet<string>): boolean {
	try {
		const url = new URL(raw);
		return url.protocol === "https:" && hosts.has(url.hostname);
	} catch {
		return false;
	}
}

function readIosListing(value: unknown): MobileInstallCatalog["ios"] | null {
	if (!isRecord(value)) return null;
	const version = value.versionName;
	const route = value.route;
	const url = value.url;
	if (typeof version !== "string" || !VERSION_PATTERN.test(version)) return null;
	if (route !== "app-store" && route !== "test-flight") return null;
	if (typeof url !== "string" || !isHttpsHost(url, route === "test-flight" ? TEST_FLIGHT_HOSTS : APP_STORE_HOSTS)) return null;
	return { version, route, url };
}

/** 只读官方清单。Android 项沿用安装包校验；iOS 只接受 App Store / TestFlight。缺某一端不否决另一端。 */
export function readOfficialMobileCatalog(raw: unknown): MobileInstallCatalog | null {
	if (!isRecord(raw) || raw.schema !== 1 || raw.appId !== "com.pideck.mobile" || raw.channel !== "stable") return null;
	const android = readOfficialMobileApk(raw);
	const ios = readIosListing(raw.ios);
	return {
		...(android ? { android: { version: android.version } } : {}),
		...(ios ? { ios } : {}),
	};
}

function assertRedirectHost(url: string): void {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error("MOBILE_APK_UNTRUSTED_URL");
	}
	if (parsed.protocol !== "https:" || !REDIRECT_HOSTS.has(parsed.hostname)) throw new Error("MOBILE_APK_UNTRUSTED_URL");
}

async function* readBody(response: MobileApkResponse, limit: number): AsyncGenerator<Uint8Array> {
	let seen = 0;
	const take = (chunk: Uint8Array): Uint8Array => {
		seen += chunk.byteLength;
		if (seen > limit) throw new Error("MOBILE_APK_TOO_LARGE");
		return chunk;
	};
	if (response.body && typeof response.body.getReader === "function") {
		const reader = response.body.getReader();
		try {
			while (true) {
				const next = await reader.read();
				if (next.done) return;
				if (next.value && next.value.byteLength > 0) yield take(next.value);
			}
		} finally {
			reader.releaseLock();
		}
	}
	if (typeof response.arrayBuffer === "function") {
		const chunk = take(new Uint8Array(await response.arrayBuffer()));
		if (chunk.byteLength > 0) yield chunk;
		return;
	}
	throw new Error("MOBILE_APK_EMPTY");
}

async function fetchBounded(fetchImpl: MobileApkFetcher, url: string, timeoutMs: number, limit: number): Promise<Uint8Array> {
	const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
	assertRedirectHost(response.url || url);
	if (!response.ok) throw new Error(`MOBILE_APK_HTTP_${response.status}`);
	const chunks: Uint8Array[] = [];
	for await (const chunk of readBody(response, limit)) chunks.push(chunk);
	return Buffer.concat(chunks);
}

function httpStatus(error: Error): number | undefined {
	const match = /^MOBILE_APK_HTTP_(\d+)$/.exec(error.message);
	return match ? Number(match[1]) : undefined;
}

function shouldTryNext(error: Error, attempt: number): "retry" | "next" | "stop" {
	const status = httpStatus(error);
	if (status === 404 || status === 410) return "next";
	if (status !== undefined && status < 500 && status !== 408 && status !== 429) return "stop";
	return attempt === 0 ? "retry" : "next";
}

/** 清单里的包地址仍是 GitHub 不可变路径；下载先走同一路径的 AtomGit / gitcode，GitHub 只作备用。 */
export function apkMirrorUrls(canonical: string): string[] {
	const parsed = new URL(canonical);
	if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" || parsed.username || parsed.password || parsed.port) return [canonical];
	const mirrors = MIRROR_HOSTS.map((host) => {
		const next = new URL(parsed.toString());
		next.hostname = host;
		return next.toString();
	});
	return [...mirrors, canonical];
}

async function fetchFirst(fetchImpl: MobileApkFetcher, urls: readonly string[], timeoutMs: number, limit: number): Promise<Uint8Array> {
	let last = new Error("MOBILE_APK_DOWNLOAD_FAILED");
	for (const url of urls) {
		for (let attempt = 0; attempt < 2; attempt += 1) {
			try {
				return await fetchBounded(fetchImpl, url, timeoutMs, limit);
			} catch (error) {
				last = error instanceof Error ? error : last;
				const next = shouldTryNext(last, attempt);
				if (next === "retry") continue;
				if (next === "stop") throw new Error("MOBILE_APK_DOWNLOAD_FAILED");
				break;
			}
		}
	}
	throw last.message.startsWith("MOBILE_APK_HTTP_") ? new Error("MOBILE_APK_DOWNLOAD_FAILED") : last;
}

async function downloadFirst(fetchImpl: MobileApkFetcher, urls: readonly string[], timeoutMs: number, expected: OfficialApk, file: string): Promise<void> {
	let last = new Error("MOBILE_APK_DOWNLOAD_FAILED");
	for (const url of urls) {
		try {
			await downloadToFile(fetchImpl, url, timeoutMs, expected, file);
			return;
		} catch (error) {
			last = error instanceof Error ? error : last;
			await rm(file, { force: true });
			if (last.message === "MOBILE_APK_CHECKSUM") continue;
			const next = shouldTryNext(last, 1);
			if (next === "stop") throw new Error("MOBILE_APK_DOWNLOAD_FAILED");
		}
	}
	throw last.message.startsWith("MOBILE_APK_HTTP_") ? new Error("MOBILE_APK_DOWNLOAD_FAILED") : last;
}

async function downloadToFile(fetchImpl: MobileApkFetcher, url: string, timeoutMs: number, expected: OfficialApk, file: string): Promise<void> {
	const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
	assertRedirectHost(response.url || url);
	if (!response.ok) throw new Error(`MOBILE_APK_HTTP_${response.status}`);
	const hash = createHash("sha256");
	let size = 0;
	const sink = createWriteStream(file);
	try {
		for await (const chunk of readBody(response, expected.size)) {
			size += chunk.byteLength;
			hash.update(chunk);
			if (!sink.write(chunk)) await new Promise<void>((resolve) => sink.once("drain", () => resolve()));
		}
	} catch (error) {
		sink.destroy();
		throw error;
	}
	await new Promise<void>((resolve, reject) => {
		sink.end(() => resolve());
		sink.once("error", reject);
	});
	if (size !== expected.size || hash.digest("hex") !== expected.sha256) throw new Error("MOBILE_APK_CHECKSUM");
}

/**
 * 官方 APK 的本机缓存。设置页「下载到电脑」和 Web/隧道上的扫码安装读的是同一份文件。
 * 下载地址只来自官方清单校验结果，不接受外部传入。
 */
export class MobileApkOffer {
	private inflight: Promise<MobileApkInfo> | null = null;

	constructor(
		private readonly dir: string,
		private readonly fetchImpl: MobileApkFetcher,
	) {}

	async status(): Promise<MobileApkInfo> {
		const cached = await this.cached();
		return cached ? { ready: true, version: cached.version } : { ready: false };
	}

	/** 只拉官方清单 JSON，不下载安装包。 */
	async catalog(): Promise<MobileApkInfo> {
		const manifestBytes = await fetchFirst(this.fetchImpl, MOBILE_APK_MANIFEST_URLS, MANIFEST_TIMEOUT_MS, MAX_MANIFEST_BYTES);
		const catalog = readOfficialMobileCatalog(JSON.parse(Buffer.from(manifestBytes).toString("utf8")));
		if (!catalog) throw new Error("MOBILE_APK_MANIFEST_REJECTED");
		const cached = await this.cached();
		return { ready: Boolean(cached), version: cached?.version, catalog };
	}

	prepare(): Promise<MobileApkInfo> {
		this.inflight ??= this.prepareOnce().finally(() => {
			this.inflight = null;
		});
		return this.inflight;
	}

	async copyTo(destination: string): Promise<void> {
		const cached = await this.cached();
		if (!cached) throw new Error("MOBILE_APK_NOT_READY");
		await copyFile(this.apkPath(), destination);
	}

	serve(response: ServerResponse, head: boolean): boolean {
		const file = this.apkPath();
		let size = 0;
		try {
			size = statSync(file).size;
		} catch {
			return false;
		}
		if (size <= 0 || size > MAX_APK_BYTES) return false;
		response.writeHead(200, {
			"content-type": "application/vnd.android.package-archive",
			"content-length": String(size),
			"content-disposition": 'attachment; filename="PiDeck-Mobile.apk"',
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
		});
		if (head) {
			response.end();
			return true;
		}
		const stream = createReadStream(file);
		stream.on("error", () => response.destroy());
		response.on("close", () => stream.destroy());
		stream.pipe(response);
		return true;
	}

	private apkPath(): string {
		return join(this.dir, "current.apk");
	}

	private async cached(): Promise<{ version: string } | null> {
		try {
			const meta = JSON.parse(await readFile(join(this.dir, "current.json"), "utf8")) as { version?: unknown; bytes?: unknown };
			const file = await stat(this.apkPath());
			if (typeof meta.version !== "string" || meta.bytes !== file.size || file.size <= 0 || file.size > MAX_APK_BYTES) return null;
			return { version: meta.version };
		} catch {
			return null;
		}
	}

	private async prepareOnce(): Promise<MobileApkInfo> {
		const manifestBytes = await fetchFirst(this.fetchImpl, MOBILE_APK_MANIFEST_URLS, MANIFEST_TIMEOUT_MS, MAX_MANIFEST_BYTES);
		const official = readOfficialMobileApk(JSON.parse(Buffer.from(manifestBytes).toString("utf8")));
		if (!official) throw new Error("MOBILE_APK_MANIFEST_REJECTED");
		const existing = await this.cached();
		if (existing?.version === official.version) {
			const meta = JSON.parse(await readFile(join(this.dir, "current.json"), "utf8")) as { sha256?: unknown };
			if (meta.sha256 === official.sha256) return { ready: true, version: official.version };
		}
		await mkdir(this.dir, { recursive: true });
		const partial = join(this.dir, "current.apk.partial");
		try {
			await downloadFirst(this.fetchImpl, apkMirrorUrls(official.url), APK_TIMEOUT_MS, official, partial);
			await rename(partial, this.apkPath());
		} catch (error) {
			await rm(partial, { force: true });
			throw error;
		}
		await writeFile(join(this.dir, "current.json"), JSON.stringify({ version: official.version, sha256: official.sha256, bytes: official.size, url: official.url }), "utf8");
		return { ready: true, version: official.version };
	}
}

let installed: MobileApkOffer | null = null;

export function installMobileApkOffer(offer: MobileApkOffer | null): void {
	installed = offer;
}

export function getMobileApkOffer(): MobileApkOffer | null {
	return installed;
}

/** 缓存还没准备好时返回 false，由调用方回 404。不把请求路径拼进文件名。 */
export function serveInstalledMobileApk(response: ServerResponse, head: boolean): boolean {
	return installed?.serve(response, head) ?? false;
}

export async function removeMobileApkCache(dir: string): Promise<void> {
	await rm(dir, { recursive: true, force: true });
}

export { MOBILE_APK_DOWNLOAD_PATH };
