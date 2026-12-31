import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { MAC_MANUAL_LATEST_RELEASE_URL, GITHUB_LATEST_RELEASE_API, createManualUpdateChecker, createMacManualUpdateChecker, parseGitHubReleaseVersion, parseLatestReleaseTagFromJson, resolveLatestReleaseVersion, shouldReadJsonBody } = loadTsCommonJs("src/main/update/macManualUpdate.ts", {
	stubs: {
		electron: {
			net: {
				fetch: async () => {
					throw new Error("not used in test");
				},
			},
		},
	},
});

// dev 通道 releases 列表 URL 与 ChannelSwitchService 同源（GITHUB_RELEASES_API）；单独加载取常量做断言。
const { GITHUB_RELEASES_API } = loadTsCommonJs("src/main/update/ChannelSwitchService.ts");

test("parseGitHubReleaseVersion accepts a redirected latest-release tag only", () => {
	assert.equal(parseGitHubReleaseVersion("https://github.com/ayuayue/PiDeck/releases/tag/v0.7.4"), "0.7.4");
	assert.equal(parseGitHubReleaseVersion("https://github.com/ayuayue/PiDeck/releases/tag/0.7.4-beta.1"), "0.7.4-beta.1");
	assert.equal(parseGitHubReleaseVersion("https://github.com/ayuayue/PiDeck/releases/latest"), null);
	assert.equal(parseGitHubReleaseVersion("https://atomgit.com/ayuayue/PiDeck/releases/latest"), null);
	assert.equal(parseGitHubReleaseVersion("not a URL"), null);
});

test("parseLatestReleaseTagFromJson reads AtomGit / GitHub REST tag_name", () => {
	assert.equal(parseLatestReleaseTagFromJson(JSON.stringify({ tag_name: "v0.7.6" })), "0.7.6");
	assert.equal(parseLatestReleaseTagFromJson(JSON.stringify({ tag_name: "0.7.6" })), "0.7.6");
	assert.equal(parseLatestReleaseTagFromJson("{"), null);
	assert.equal(parseLatestReleaseTagFromJson(JSON.stringify({ name: "v0.7.6" })), null);
});

test("resolveLatestReleaseVersion prefers a GitHub tag URL, then JSON tag_name", () => {
	assert.equal(
		resolveLatestReleaseVersion({
			url: "https://github.com/ayuayue/PiDeck/releases/tag/v0.7.4",
			body: JSON.stringify({ tag_name: "v9.9.9" }),
		}),
		"0.7.4",
	);
	assert.equal(
		resolveLatestReleaseVersion({
			url: "https://api.atomgit.com/api/v5/repos/ayuayue/PiDeck/releases/latest",
			body: JSON.stringify({ tag_name: "v0.7.6" }),
		}),
		"0.7.6",
	);
	assert.equal(
		resolveLatestReleaseVersion({
			url: "https://atomgit.com/ayuayue/PiDeck/releases/latest",
		}),
		null,
	);
});

test("shouldReadJsonBody is true for OpenAPI hosts and JSON content types", () => {
	assert.equal(shouldReadJsonBody("https://api.atomgit.com/api/v5/repos/ayuayue/PiDeck/releases/latest", "text/plain"), true);
	assert.equal(shouldReadJsonBody("https://api.github.com/repos/ayuayue/PiDeck/releases/latest", ""), true);
	assert.equal(shouldReadJsonBody("https://github.com/ayuayue/PiDeck/releases/latest", "text/html"), false);
	assert.equal(shouldReadJsonBody("https://atomgit.com/ayuayue/PiDeck/releases/latest", "text/html"), false);
	assert.equal(shouldReadJsonBody("https://example.com/latest", "application/json; charset=utf-8"), true);
});

test("manual checker uses the static latest redirect, then REST latest to recommend a device asset", async () => {
	const requestedUrls = [];
	const check = createManualUpdateChecker({
		platform: "darwin",
		arch: "arm64",
		fetchLatestRelease: async (url) => {
			requestedUrls.push(url);
			if (url === MAC_MANUAL_LATEST_RELEASE_URL) {
				return {
					ok: true,
					status: 200,
					url: "https://github.com/ayuayue/PiDeck/releases/tag/v0.7.4",
				};
			}
			assert.equal(url, GITHUB_LATEST_RELEASE_API);
			return {
				ok: true,
				status: 200,
				url,
				body: JSON.stringify({
					tag_name: "v0.7.4",
					html_url: "https://github.com/ayuayue/PiDeck/releases/tag/v0.7.4",
					assets: [
						{ name: "PiDeck-0.7.4-arm64.dmg", browser_download_url: "https://github.com/a/arm64.dmg", size: 1024 },
						{ name: "PiDeck-0.7.4-x64.dmg", browser_download_url: "https://github.com/a/x64.dmg", size: 2048 },
					],
				}),
			};
		},
	});

	const result = await check("0.7.3-beta");
	assert.deepEqual(requestedUrls, [MAC_MANUAL_LATEST_RELEASE_URL, GITHUB_LATEST_RELEASE_API]);
	assert.equal(result.latestVersion, "0.7.4");
	assert.equal(result.hasUpdate, true);
	assert.equal(result.recommendedDownload.assetName, "PiDeck-0.7.4-arm64.dmg");
	assert.equal(result.recommendedDownload.arch, "arm64");
});

test("manual macOS checker does not flag the same stable version", async () => {
	const check = createMacManualUpdateChecker({
		fetchLatestRelease: async () => ({
			ok: true,
			status: 200,
			url: "https://github.com/ayuayue/PiDeck/releases/tag/v0.7.4",
		}),
	});

	const result = await check("0.7.4");
	assert.equal(result.latestVersion, "0.7.4");
	assert.equal(result.hasUpdate, false);
});

test("manual macOS checker does not roll a stable client back to an older prerelease tag (0.8.0 vs v0.8.0-beta.9)", async () => {
	// GitHub /latest 在仅剩预发布时会 302 到最新 prerelease tag；正式版客户端不高于它即无更新。
	const check = createMacManualUpdateChecker({
		fetchLatestRelease: async () => ({
			ok: true,
			status: 200,
			url: "https://github.com/ayuayue/PiDeck/releases/tag/v0.8.0-beta.9",
		}),
	});

	const result = await check("0.8.0");
	assert.equal(result.latestVersion, "0.8.0-beta.9");
	assert.equal(result.hasUpdate, false);
});

test("manual macOS checker reads AtomGit OpenAPI tag_name when the HTML page has no tag URL", async () => {
	let requestedUrl = "";
	const apiUrl = "https://api.atomgit.com/api/v5/repos/ayuayue/PiDeck/releases/latest";
	const check = createMacManualUpdateChecker({
		fetchLatestRelease: async (url) => {
			requestedUrl = url;
			return {
				ok: true,
				status: 200,
				url: apiUrl,
				body: JSON.stringify({ tag_name: "v0.7.6", release_status: "latest" }),
			};
		},
	});

	const result = await check("0.7.6", apiUrl);
	assert.equal(requestedUrl, apiUrl);
	assert.equal(result.latestVersion, "0.7.6");
	assert.equal(result.hasUpdate, false);
	assert.equal(result.recommendedDownload, null);
});

test("manual checker recommends an AtomGit asset and builds the AtomGit release page without html_url", async () => {
	const apiUrl = "https://api.atomgit.com/api/v5/repos/ayuayue/PiDeck/releases/latest";
	const check = createManualUpdateChecker({
		platform: "linux",
		arch: "arm64",
		target: { platform: "linux", arch: "arm64", installKind: "appimage", translated: false },
		fetchLatestRelease: async (url) => {
			assert.equal(url, apiUrl);
			return {
				ok: true,
				status: 200,
				url: apiUrl,
				body: JSON.stringify({
					tag_name: "v0.9.1",
					assets: [
						{ name: "PiDeck-x86_64.AppImage", browser_download_url: "https://atomgit.com/a/PiDeck-x86_64.AppImage" },
						{ name: "PiDeck-arm64.AppImage", browser_download_url: "https://atomgit.com/a/PiDeck-arm64.AppImage", size: 4096 },
					],
				}),
			};
		},
	});

	const result = await check("0.9.0", apiUrl);
	assert.equal(result.hasUpdate, true);
	assert.equal(result.recommendedDownload.assetName, "PiDeck-arm64.AppImage");
	assert.equal(result.recommendedDownload.releasePageUrl, "https://atomgit.com/ayuayue/PiDeck/releases/tag/v0.9.1");
});

test("manual checker keeps the update when GitHub asset lookup fails (rate limit / offline)", async () => {
	const check = createManualUpdateChecker({
		platform: "darwin",
		arch: "arm64",
		fetchLatestRelease: async (url) => {
			if (url === MAC_MANUAL_LATEST_RELEASE_URL) {
				return { ok: true, status: 200, url: "https://github.com/ayuayue/PiDeck/releases/tag/v0.9.1" };
			}
			throw new Error("API rate limited");
		},
	});

	const result = await check("0.9.0");
	assert.equal(result.latestVersion, "0.9.1");
	assert.equal(result.hasUpdate, true);
	assert.equal(result.recommendedDownload, null);
});

test("manual checker applies Rosetta override: x64 process recommends the native arm64 dmg", async () => {
	const check = createManualUpdateChecker({
		platform: "darwin",
		arch: "x64",
		runningUnderArm64Translation: true,
		fetchLatestRelease: async (url) => {
			if (url === MAC_MANUAL_LATEST_RELEASE_URL) {
				return { ok: true, status: 200, url: "https://github.com/ayuayue/PiDeck/releases/tag/v0.9.1" };
			}
			return {
				ok: true,
				status: 200,
				url,
				body: JSON.stringify({
					tag_name: "v0.9.1",
					assets: [
						{ name: "PiDeck-0.9.1-arm64.dmg", browser_download_url: "https://github.com/a/arm64.dmg" },
						{ name: "PiDeck-0.9.1-x64.dmg", browser_download_url: "https://github.com/a/x64.dmg" },
					],
				}),
			};
		},
	});

	const result = await check("0.9.0");
	assert.equal(result.recommendedDownload.arch, "arm64");
	assert.equal(result.recommendedDownload.translated, true);
});

for (const source of ["github", "atomgit"]) {
	for (const version of ["0.9.9", "1.0.0", "1.1.0-beta.1", "2.0.0", "2.0.1", "3.0.0", "2.0.0-beta.1"]) {
		test(`manual checker: ${source} ${version} respects the Electron version boundary`, async () => {
			const apiUrl = "https://api.atomgit.com/api/v5/repos/ayuayue/PiDeck/releases/latest";
			const requestedUrls = [];
			const check = createManualUpdateChecker({
				platform: "darwin",
				arch: "arm64",
				fetchLatestRelease: async (url) => {
					requestedUrls.push(url);
					const release = { tag_name: `v${version}`, assets: [{ name: `PiDeck-${version}-arm64.dmg`, browser_download_url: "https://example.com/arm64.dmg" }] };
					return source === "github" && url === MAC_MANUAL_LATEST_RELEASE_URL ? { ok: true, status: 200, url: `https://github.com/ayuayue/PiDeck/releases/tag/v${version}` } : { ok: true, status: 200, url, body: JSON.stringify(release) };
				},
			});
			const result = await check("0.9.8", source === "atomgit" ? apiUrl : undefined);
			const compatible = version === "0.9.9";
			assert.equal(result.hasUpdate, compatible);
			assert.equal(result.recommendedDownload?.version ?? null, compatible ? version : null);
			assert.equal(requestedUrls.length, source === "github" && compatible ? 2 : 1);
		});
	}
}

for (const embedded of [true, false]) {
	test(`manual checker revalidates the version when ${embedded ? "embedded metadata" : "asset lookup"} advances to 2.x`, async () => {
		const check = createManualUpdateChecker({
			platform: "darwin",
			arch: "arm64",
			fetchLatestRelease: async (url) => {
				const body = JSON.stringify({ tag_name: "v2.0.0", assets: [{ name: "PiDeck-2.0.0-arm64.dmg", browser_download_url: "https://example.com/arm64.dmg" }] });
				return url === MAC_MANUAL_LATEST_RELEASE_URL ? { ok: true, status: 200, url: "https://github.com/ayuayue/PiDeck/releases/tag/v0.9.9", ...(embedded ? { body } : {}) } : { ok: true, status: 200, url, body };
			},
		});
		const result = await check("0.9.8");
		assert.equal(result.hasUpdate, false);
		assert.equal(result.recommendedDownload, null);
	});
}

test("dev channel ignores newer architecture prereleases and keeps the latest Electron prerelease", async () => {
	const check = createManualUpdateChecker({
		channel: "dev",
		platform: "darwin",
		arch: "arm64",
		fetchReleases: async () => ({
			ok: true,
			status: 200,
			body: JSON.stringify(["0.9.9-beta.2", "1.0.0-beta.1", "2.0.0-beta.1", "3.0.0-beta.1"].map((version) => ({ tag_name: `v${version}`, prerelease: true, assets: [{ name: `PiDeck-${version}-arm64.dmg`, browser_download_url: "https://example.com/arm64.dmg" }] }))),
		}),
	});
	const result = await check("0.9.9-beta.1");
	assert.equal(result.latestVersion, "0.9.9-beta.2");
	assert.equal(result.hasUpdate, true);
	assert.equal(result.recommendedDownload?.version, "0.9.9-beta.2");
});

test("dev channel reports no update when only newer architecture prereleases exist", async () => {
	const check = createManualUpdateChecker({
		channel: "dev",
		platform: "darwin",
		arch: "arm64",
		fetchReleases: async () => ({
			ok: true,
			status: 200,
			body: JSON.stringify([{ tag_name: "v2.0.0-beta.1", prerelease: true }]),
		}),
	});
	const result = await check("0.9.9-beta.1");
	assert.equal(result.hasUpdate, false);
	assert.equal(result.recommendedDownload, null);
});

test("manual delivery uses the selected AtomGit 0.x assets without querying latest, even alongside NSH", async () => {
	const { checkReleaseLines } = loadTsCommonJs("src/main/update/releaseLines.ts");
	const fetchList = async (url) => {
		assert.match(url, /^https:\/\/api\.atomgit\.com\/api\/v5\/repos\/ayuayue\/PiDeck\/releases\?/);
		return Response.json([{ tag_name: "v1.0.0" }, { tag_name: "v0.9.9", assets: [{ name: "PiDeck-0.9.9-arm64.dmg", browser_download_url: "https://atomgit.com/a/arm64.dmg" }] }]);
	};
	const lines = await checkReleaseLines("atomgit", "dev", fetchList);
	assert.equal(lines.nshTag, "v1.0.0");
	assert.equal(lines.feedUrl, "https://atomgit.com/ayuayue/PiDeck/releases/download/v0.9.9/");
	const check = createManualUpdateChecker({ channel: "dev", platform: "darwin", arch: "arm64", fetchLatestRelease: async () => assert.fail("unexpected latest lookup") });
	const result = await check("0.9.8", "https://api.atomgit.com/api/v5/repos/ayuayue/PiDeck/releases/latest", lines);
	assert.equal(result.hasUpdate, true);
	assert.equal(result.recommendedDownload.version, "0.9.9");
	lines.electron.assets = [];
	const missing = await check("0.9.8", undefined, lines);
	assert.equal(missing.hasUpdate, true);
	assert.equal(missing.recommendedDownload, null);
});

test("manual macOS checker surfaces HTTP and unresolved latest-release failures", async () => {
	const unavailable = createMacManualUpdateChecker({
		fetchLatestRelease: async () => ({ ok: false, status: 503, url: "" }),
	});
	await assert.rejects(() => unavailable("0.7.3"), /503/);

	const spaShell = createMacManualUpdateChecker({
		fetchLatestRelease: async () => ({
			ok: true,
			status: 200,
			url: "https://atomgit.com/ayuayue/PiDeck/releases/latest",
		}),
	});
	await assert.rejects(() => spaShell("0.7.3"), /did not resolve/);
});

test("dev channel picks the newest prerelease from the releases list without the /latest redirect", async () => {
	const requestedUrls = [];
	const check = createMacManualUpdateChecker({
		channel: "dev",
		platform: "darwin",
		arch: "arm64",
		fetchReleases: async (url) => {
			requestedUrls.push(url);
			return {
				ok: true,
				status: 200,
				body: JSON.stringify([
					{ tag_name: "v0.7.4", prerelease: false, assets: [{ name: "PiDeck-0.7.4-arm64.dmg", browser_download_url: "https://github.com/ayuayue/PiDeck/releases/download/v0.7.4/x.dmg" }] },
					{ tag_name: "v0.8.0-beta.1", prerelease: true, assets: [{ name: "PiDeck-0.8.0-beta.1-arm64.dmg", browser_download_url: "https://github.com/ayuayue/PiDeck/releases/download/v0.8.0-beta.1/x.dmg" }] },
					{
						tag_name: "v0.8.0-beta.2",
						prerelease: true,
						html_url: "https://github.com/ayuayue/PiDeck/releases/tag/v0.8.0-beta.2",
						assets: [{ name: "PiDeck-0.8.0-beta.2-arm64.dmg", browser_download_url: "https://github.com/ayuayue/PiDeck/releases/download/v0.8.0-beta.2/x.dmg" }],
					},
				]),
			};
		},
		fetchLatestRelease: async () => {
			throw new Error("dev path must not use /latest");
		},
	});

	const result = await check("0.7.3-beta");
	// dev 走 GitHub Releases API 全量列表（复用任务 6 GITHUB_RELEASES_API），不碰 /latest 302。
	assert.deepEqual(requestedUrls, [GITHUB_RELEASES_API]);
	assert.equal(result.latestVersion, "0.8.0-beta.2");
	assert.equal(result.hasUpdate, true);
	assert.equal(result.recommendedDownload.assetName, "PiDeck-0.8.0-beta.2-arm64.dmg");
});

test("dev channel reports the newest prerelease even when it has no matching asset", async () => {
	const check = createManualUpdateChecker({
		channel: "dev",
		platform: "darwin",
		arch: "arm64",
		fetchReleases: async () => ({
			ok: true,
			status: 200,
			body: JSON.stringify([{ tag_name: "v0.8.0-beta.1", prerelease: true, assets: [] }]),
		}),
	});
	const result = await check("0.7.3-beta");
	assert.equal(result.latestVersion, "0.8.0-beta.1");
	assert.equal(result.hasUpdate, true);
	assert.equal(result.recommendedDownload, null);
});

test("manual checker falls back to REST latest when net.fetch does not expose the redirect URL", async () => {
	// Electron 43 的 net.fetch() 跟随 302 后 response.url 为空：GitHub 的 HTML 重定向
	// 拿不到 /releases/tag/vX.Y.Z，必须在报错前改读 REST latest 的 tag_name。
	const requestedUrls = [];
	const check = createManualUpdateChecker({
		platform: "darwin",
		arch: "arm64",
		fetchLatestRelease: async (url) => {
			requestedUrls.push(url);
			if (url === MAC_MANUAL_LATEST_RELEASE_URL) {
				return { ok: true, status: 200, url: "" };
			}
			assert.equal(url, GITHUB_LATEST_RELEASE_API);
			return {
				ok: true,
				status: 200,
				url,
				body: JSON.stringify({
					tag_name: "v0.9.2",
					html_url: "https://github.com/ayuayue/PiDeck/releases/tag/v0.9.2",
					assets: [{ name: "PiDeck-0.9.2-arm64.dmg", browser_download_url: "https://github.com/a/arm64.dmg" }],
				}),
			};
		},
	});

	const result = await check("0.9.1");
	assert.deepEqual(requestedUrls, [MAC_MANUAL_LATEST_RELEASE_URL, GITHUB_LATEST_RELEASE_API]);
	assert.equal(result.latestVersion, "0.9.2");
	assert.equal(result.hasUpdate, true);
	assert.equal(result.recommendedDownload.assetName, "PiDeck-0.9.2-arm64.dmg");
});

test("manual checker falls back to GitHub when the AtomGit mirror is rate limited", async () => {
	const apiUrl = "https://api.atomgit.com/api/v5/repos/ayuayue/PiDeck/releases/latest";
	const requestedUrls = [];
	const check = createManualUpdateChecker({
		platform: "darwin",
		arch: "arm64",
		fetchLatestRelease: async (url) => {
			requestedUrls.push(url);
			if (url === apiUrl) return { ok: false, status: 429, url };
			if (url === MAC_MANUAL_LATEST_RELEASE_URL) {
				return { ok: true, status: 200, url: "https://github.com/ayuayue/PiDeck/releases/tag/v0.9.1" };
			}
			assert.equal(url, GITHUB_LATEST_RELEASE_API);
			return {
				ok: true,
				status: 200,
				url,
				body: JSON.stringify({
					tag_name: "v0.9.1",
					assets: [{ name: "PiDeck-0.9.1-arm64.dmg", browser_download_url: "https://github.com/a/arm64.dmg" }],
				}),
			};
		},
	});

	const result = await check("0.9.0", apiUrl);
	assert.deepEqual(requestedUrls, [apiUrl, MAC_MANUAL_LATEST_RELEASE_URL, GITHUB_LATEST_RELEASE_API]);
	assert.equal(result.latestVersion, "0.9.1");
	assert.equal(result.hasUpdate, true);
	assert.equal(result.recommendedDownload.assetName, "PiDeck-0.9.1-arm64.dmg");
});

test("dev channel uses the AtomGit latest release when a mirror source is configured", async () => {
	const apiUrl = "https://api.atomgit.com/api/v5/repos/ayuayue/PiDeck/releases/latest";
	const check = createManualUpdateChecker({
		channel: "dev",
		platform: "darwin",
		arch: "arm64",
		fetchReleases: async () => {
			throw new Error("dev + mirror must not force the GitHub prerelease list");
		},
		fetchLatestRelease: async (url) => {
			assert.equal(url, apiUrl);
			return {
				ok: true,
				status: 200,
				url: apiUrl,
				body: JSON.stringify({
					tag_name: "v0.9.1",
					assets: [{ name: "PiDeck-0.9.1-arm64.dmg", browser_download_url: "https://atomgit.com/a/arm64.dmg" }],
				}),
			};
		},
	});

	const result = await check("0.9.0-beta.2", apiUrl);
	assert.equal(result.latestVersion, "0.9.1");
	assert.equal(result.hasUpdate, true);
	assert.equal(result.recommendedDownload.assetName, "PiDeck-0.9.1-arm64.dmg");
});

test("dev channel falls back to the GitHub prerelease list when the mirror is rate limited", async () => {
	const apiUrl = "https://api.atomgit.com/api/v5/repos/ayuayue/PiDeck/releases/latest";
	const requestedUrls = [];
	const check = createManualUpdateChecker({
		channel: "dev",
		platform: "darwin",
		arch: "arm64",
		fetchLatestRelease: async (url) => {
			assert.equal(url, apiUrl);
			return { ok: false, status: 429, url };
		},
		fetchReleases: async (url) => {
			requestedUrls.push(url);
			return {
				ok: true,
				status: 200,
				body: JSON.stringify([{ tag_name: "v0.9.1-beta.3", prerelease: true, assets: [] }]),
			};
		},
	});

	const result = await check("0.9.1-beta.2", apiUrl);
	assert.deepEqual(requestedUrls, [GITHUB_RELEASES_API]);
	assert.equal(result.latestVersion, "0.9.1-beta.3");
	assert.equal(result.hasUpdate, true);
});

test("manual checker falls back to the REST API when the GitHub latest page is unreachable", async () => {
	// 国内直连 github.com 的 HTML 页面可能超时，但 api.github.com 仍可用：
	// 版本检查不能因为 /releases/latest 这一步网络失败就整体失败。
	const requestedUrls = [];
	const check = createManualUpdateChecker({
		platform: "darwin",
		arch: "arm64",
		fetchLatestRelease: async (url) => {
			requestedUrls.push(url);
			if (url === MAC_MANUAL_LATEST_RELEASE_URL) {
				throw new Error("net::ERR_CONNECTION_TIMED_OUT");
			}
			assert.equal(url, GITHUB_LATEST_RELEASE_API);
			return {
				ok: true,
				status: 200,
				url,
				body: JSON.stringify({
					tag_name: "v0.9.3",
					assets: [{ name: "PiDeck-0.9.3-arm64.dmg", browser_download_url: "https://github.com/a/arm64.dmg" }],
				}),
			};
		},
	});

	const result = await check("0.9.2");
	assert.deepEqual(requestedUrls, [MAC_MANUAL_LATEST_RELEASE_URL, GITHUB_LATEST_RELEASE_API]);
	assert.equal(result.latestVersion, "0.9.3");
	assert.equal(result.hasUpdate, true);
	assert.equal(result.recommendedDownload.assetName, "PiDeck-0.9.3-arm64.dmg");
});
