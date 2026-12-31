import type { UpdateChannel } from "../../shared/types/app";
import type { UpdateSourceId } from "../../shared/types/settings";
import { atomGitLatestReleaseApiUrl, atomGitReleasesBase } from "../../shared/updateSources";
import { compareVersions } from "../utils/versionCompare";
import { GITHUB_RELEASES_API } from "./ChannelSwitchService";
import { selectNewestRelease } from "./manualUpdateSelection";
import { RELEASES_URL } from "./releaseRepo";
import { toReleaseList, type GithubReleaseLike } from "./releaseSelection";

export type ReleaseLines = {
	source: UpdateSourceId;
	electron: GithubReleaseLike | null;
	feedUrl?: string;
	nshTag?: string;
};

/** NSH 只展示正式版。只传 tag，不接受发布元数据中的外部跳转地址。 */
function newestNshTag(releases: GithubReleaseLike[]): string | undefined {
	let newest: string | undefined;
	for (const { tag_name: tag, draft, prerelease } of releases) {
		if (draft || prerelease || typeof tag !== "string" || !/^v?1\.\d+\.\d+$/i.test(tag)) continue;
		if (!newest || compareVersions(tag, newest) > 0) newest = tag;
	}
	return newest;
}

/** 两条发布线共用一次列表查询。按 tag 固定清单及安装包目录，不经过可能指向 NSH 的 latest。 */
export async function checkReleaseLines(source: UpdateSourceId, channel: UpdateChannel, netFetch: (url: string, init: RequestInit) => Promise<Response>): Promise<ReleaseLines> {
	const mirror = source === "atomgit";
	const api = mirror ? atomGitLatestReleaseApiUrl().replace(/\/latest$/, "") : GITHUB_RELEASES_API;
	const base = mirror ? `${atomGitReleasesBase()}/releases` : RELEASES_URL;
	const headers = { "User-Agent": "PiDeck-UpdateService", Accept: "application/json" };
	const signal = AbortSignal.timeout(10000);
	const releases: GithubReleaseLike[] = [];
	// 镜像不发布 dev 包，继续沿用镜像只检查 stable 的规则。
	const target = mirror ? "stable" : channel;
	let electron: GithubReleaseLike | null = null;
	let nshTag: string | undefined;
	// 任一发布线都可能被另一条挤到下一页。共用请求预算，避免无限翻页。
	const pageSize = 30;
	for (let page = 1; page <= 3; page++) {
		let body: unknown;
		try {
			const response = await netFetch(`${api}?per_page=${pageSize}&page=${page}`, { headers, signal });
			if (!response.ok) throw new Error(`Release list request failed (${response.status}).`);
			body = await response.json();
			if (!Array.isArray(body)) throw new Error("Invalid release list.");
		} catch (error) {
			// 补查 NSH 失败不应丢弃已经找到的 Electron 维护版。
			if (electron) break;
			throw error;
		}
		releases.push(...toReleaseList(body));
		electron = selectNewestRelease(releases, target);
		nshTag = newestNshTag(releases);
		if (body.length < pageSize || (electron && nshTag)) break;
	}
	if (!releases.length) throw new Error("Empty release list.");
	const feedUrl = electron?.tag_name ? `${base}/download/${encodeURIComponent(electron.tag_name.trim())}/` : undefined;
	return { source, electron, feedUrl, nshTag };
}
