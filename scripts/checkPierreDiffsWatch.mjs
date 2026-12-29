#!/usr/bin/env node
/**
 * @pierre/diffs 上游更新巡检（快速、可重入、低噪音）。
 *
 * 为什么需要：PiDeck 已用 @pierre/diffs 统一文件查看/编辑与 Diff，并在上游缺口上自建了
 * 代码折叠外的查找/汉化/批注/划选等能力。上游的代码折叠（PR #999、PR #1346、issue #1146）
 * 仍在演进，每天需要低成本发现新版本、主线提交和相关 PR/Issue 状态变化。
 *
 * 流程（详见 docs/pierre-diffs-upstream-watch.md）：
 *   1. 从 package-lock / node_modules / package.json 读当前安装版本；
 *   2. 并行查 npm 版本、GitHub Releases、相关开放 PR/Issue、跟踪中的 PR/Issue；
 *   3. 按安装版本发布日拉取 packages/diffs 之后的提交；
 *   4. 与本地状态文件（.pi/pierre-diffs-watch-state.json，已 gitignore）对比，只输出新增/变化；
 *   5. 无新发现时首行只输出「无发现」；默认原子落盘状态，重跑不会重复告警。
 *
 * 用法：node scripts/checkPierreDiffsWatch.mjs [--all] [--no-save] [--json] [--state <path>]
 * 环境变量：GITHUB_TOKEN（可选，提高 API 配额；缺省时自动取本机 `gh auth token`）；
 *           PIERRE_WATCH_STATE（可选，覆盖状态路径）。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const NPM_PACKAGE = "@pierre/diffs";
export const UPSTREAM_REPO = "pierrecomputer/pierre";
const DEFAULT_STATE_PATH = join(ROOT, ".pi", "pierre-diffs-watch-state.json");
const UA = "PiDeck-PierreDiffsWatch/1.0";

/** 长期跟踪的上游 PR / Issue：状态、合并、评论数或提交数变化都会触发报告。 */
export const WATCHED_ITEMS = [
	{ number: 999, type: "pr", label: "代码折叠（File / FileDiff folding）", capabilities: ["folding"] },
	{ number: 1346, type: "pr", label: "宿主自定义折叠行范围 foldedRanges", capabilities: ["folding"] },
	{ number: 1146, type: "issue", label: "FileDiff 宿主折叠行范围提案", capabilities: ["folding"] },
];

/** PiDeck 自建能力 → 上游更新关键词。命中只表示「值得看一眼」，不直接等于可替换。 */
export const CAPABILITIES = [
	{
		key: "folding",
		label: "代码折叠",
		patterns: [/\bfold(?:ing|ed|s|able)?\b/i, /\bfoldedRanges\b/i, /代码折叠/],
	},
	{
		key: "search",
		label: "只读/Diff 查找",
		patterns: [/\bread-?only\s+search\b/i, /\brenderSearchPanel\b/i, /\bfind and replace\b/i, /\bfind-in-file\b/i, /\bopenSearch\b/i, /\bfind\/replace\b/i, /\b(?:read-?only|diff)\b.*\bsearch\b/i, /\bsearch\b.*\b(?:read-?only|diff)\b/i],
	},
	{
		key: "i18n",
		label: "三语汉化 / i18n",
		patterns: [/\bi18n\b/i, /\blocal(?:e|es|ization|isation)\b/i, /\btranslation(?:s)?\b/i, /\bDiffsMessage(?:Key|s)\b/i],
	},
	{
		key: "annotations",
		label: "行内批注与汇总",
		patterns: [/\blineAnnotations?\b/i, /\brenderAnnotation\b/i, /\bfull-width.*annotation/i, /\bmulti-line comments?\b/i, /\bannotation(?:s)?\b/i, /\bdecorations?\b/i],
	},
	{
		key: "selection",
		label: "划选引用 / 侧边提问",
		patterns: [/\bselection action(?:s)?\b/i, /\brenderSelectionAction\b/i, /\bmulti-line selection\b/i, /\bmore than one line range\b/i, /\bselected line ranges?\b/i, /\bline selection\b/i, /\bselection pill\b/i],
	},
];

const CAPABILITY_LABEL = new Map(CAPABILITIES.map((cap) => [cap.key, cap.label]));
const WATCHED_FIELD_LABELS = {
	state: "状态",
	merged: "已合并",
	draft: "草稿",
	title: "标题",
	updatedAt: "更新时间",
	comments: "评论数",
	reviewComments: "评审评论数",
	commits: "提交数",
};

export function parseSemver(version) {
	const match = String(version ?? "")
		.trim()
		.replace(/^v/, "")
		.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
	if (!match) return null;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] ? match[4].split(".") : [],
	};
}

export function compareSemver(a, b) {
	const left = parseSemver(a);
	const right = parseSemver(b);
	if (!left || !right) throw new Error(`无法比较版本：${a} / ${b}`);
	for (const key of ["major", "minor", "patch"]) {
		if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
	}
	if (!left.prerelease.length && !right.prerelease.length) return 0;
	if (!left.prerelease.length) return 1;
	if (!right.prerelease.length) return -1;
	const length = Math.max(left.prerelease.length, right.prerelease.length);
	for (let index = 0; index < length; index++) {
		const x = left.prerelease[index];
		const y = right.prerelease[index];
		if (x === undefined) return -1;
		if (y === undefined) return 1;
		const xNumeric = /^\d+$/.test(x);
		const yNumeric = /^\d+$/.test(y);
		if (xNumeric && yNumeric) {
			const diff = Number(x) - Number(y);
			if (diff !== 0) return diff > 0 ? 1 : -1;
		} else if (xNumeric !== yNumeric) {
			return xNumeric ? -1 : 1;
		} else if (x !== y) {
			return x > y ? 1 : -1;
		}
	}
	return 0;
}

function compareSemverSafe(a, b) {
	try {
		return compareSemver(a, b);
	} catch {
		return String(a).localeCompare(String(b));
	}
}

export function classifyCapabilities(text) {
	const source = String(text ?? "");
	return CAPABILITIES.filter((cap) => cap.patterns.some((pattern) => pattern.test(source))).map((cap) => cap.key);
}

export function excerpt(text, maxLength = 1200) {
	const normalized = String(text ?? "")
		.replace(/\r\n/g, "\n")
		.trim();
	if (!normalized) return "";
	if (normalized.length <= maxLength) return normalized;
	return `${normalized.slice(0, maxLength).trimEnd()}…`;
}

/** 从锁文件 / node_modules / package.json 解析当前实际安装的 @pierre/diffs 版本。 */
export function extractInstalledVersion({ lock = null, pkg = null, nodePkg = null } = {}) {
	const lockVersion = lock?.packages?.["node_modules/@pierre/diffs"]?.version ?? lock?.dependencies?.["@pierre/diffs"]?.version;
	if (typeof lockVersion === "string" && parseSemver(lockVersion)) return lockVersion;
	if (typeof nodePkg?.version === "string" && parseSemver(nodePkg.version)) return nodePkg.version;
	const spec = pkg?.dependencies?.[NPM_PACKAGE] ?? pkg?.devDependencies?.[NPM_PACKAGE];
	const match = typeof spec === "string" ? spec.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/) : null;
	if (match) return match[0];
	throw new Error(`读不到 ${NPM_PACKAGE} 的安装版本（package-lock / node_modules / package.json 均缺失）`);
}

function readJsonIfExists(path) {
	if (!existsSync(path)) return null;
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
}

function readInstalledVersion(root) {
	return extractInstalledVersion({
		lock: readJsonIfExists(join(root, "package-lock.json")),
		pkg: readJsonIfExists(join(root, "package.json")),
		nodePkg: readJsonIfExists(join(root, "node_modules", "@pierre", "diffs", "package.json")),
	});
}

/**
 * GitHub API token：优先 GITHUB_TOKEN，缺省时回落到本机已登录的 `gh` CLI。
 * 为什么：未认证配额只有 60 次/小时且与出口 IP 共享，实测会被别人用光导致整次巡检失败；
 * 本机装过 gh 并登录时零配置即可拿到 5000 次/小时。取不到就安静退回未认证。
 */
let cachedGithubToken;

function resolveGithubToken() {
	if (cachedGithubToken !== undefined) return cachedGithubToken || undefined;
	const fromEnv = process.env.GITHUB_TOKEN?.trim();
	if (fromEnv) {
		cachedGithubToken = fromEnv;
		return fromEnv;
	}
	try {
		const token = execFileSync("gh", ["auth", "token"], {
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 5000,
			encoding: "utf8",
		}).trim();
		cachedGithubToken = token;
		return token || undefined;
	} catch {
		// 没装 gh / 未登录 / 超时：不影响巡检，按未认证请求继续（配额低但仍可用）。
		cachedGithubToken = "";
		return undefined;
	}
}

function githubHeaders() {
	const headers = { Accept: "application/vnd.github+json", "User-Agent": UA };
	const token = resolveGithubToken();
	if (token) headers.Authorization = `Bearer ${token}`;
	return headers;
}

async function fetchJson(url, { fetchImpl = globalThis.fetch, headers = {}, timeoutMs = 20_000 } = {}) {
	if (typeof fetchImpl !== "function") throw new Error("当前 Node 没有全局 fetch（需要 Node 18+）");
	const response = await fetchImpl(url, {
		headers: { "User-Agent": UA, ...headers },
		signal: AbortSignal.timeout(timeoutMs),
	});
	if (!response.ok) {
		const body = await response.text().catch(() => "");
		throw new Error(`GET ${url} → HTTP ${response.status}${body ? `: ${body.slice(0, 200)}` : ""}`);
	}
	return response.json();
}

function normalizeRelease(release) {
	const tag = String(release.tag_name ?? "");
	if (!tag.startsWith("diffs-v")) return null;
	const version = tag.slice("diffs-v".length);
	if (!parseSemver(version)) return null;
	return {
		version,
		name: release.name || tag,
		publishedAt: release.published_at || release.created_at || "",
		body: release.body || "",
		url: release.html_url || `https://github.com/${UPSTREAM_REPO}/releases/tag/${tag}`,
		prerelease: Boolean(release.prerelease),
	};
}

function mapNewVersions({ installedVersion, npmMetadata, releasesByVersion }) {
	const distTags = npmMetadata["dist-tags"] ?? {};
	const latest = typeof distTags.latest === "string" ? distTags.latest : installedVersion;
	const versions = Object.keys(npmMetadata.versions ?? {}).filter((version) => parseSemver(version));
	const result = new Map();

	for (const version of versions) {
		if (version.includes("-")) continue;
		if (compareSemver(version, installedVersion) <= 0) continue;
		if (compareSemver(version, latest) > 0) continue;
		result.set(version, { version, tag: "latest", prerelease: false });
	}
	for (const [tag, version] of Object.entries(distTags)) {
		if (tag === "latest" || typeof version !== "string" || !parseSemver(version)) continue;
		if (compareSemver(version, installedVersion) <= 0) continue;
		if (compareSemver(version, latest) <= 0) continue;
		result.set(version, { version, tag, prerelease: true });
	}

	return [...result.values()]
		.sort((a, b) => compareSemver(a.version, b.version))
		.map((entry) => {
			const release = releasesByVersion.get(entry.version);
			const text = `${release?.name ?? ""}\n${release?.body ?? ""}`;
			return {
				...entry,
				publishedAt: release?.publishedAt ?? "",
				url: release?.url ?? `https://github.com/${UPSTREAM_REPO}/releases/tag/diffs-v${entry.version}`,
				bodyExcerpt: excerpt(release?.body, 1800),
				capabilities: classifyCapabilities(text),
			};
		});
}

async function resolveInstalledPublishedAt({ installedVersion, releasesByVersion, fetchImpl }) {
	const known = releasesByVersion.get(installedVersion)?.publishedAt;
	if (known) return known;
	try {
		const release = normalizeRelease(
			await fetchJson(`https://api.github.com/repos/${UPSTREAM_REPO}/releases/tags/diffs-v${installedVersion}`, {
				fetchImpl,
				headers: githubHeaders(),
			}),
		);
		if (release?.publishedAt) return release.publishedAt;
	} catch {
		// 老版本 release 可能不在默认分页里；退化为最近 30 天，宁可多列不遗漏
	}
	return new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
}

async function fetchWatchedItem(entry, { fetchImpl }) {
	const endpoint = entry.type === "pr" ? "pulls" : "issues";
	const data = await fetchJson(`https://api.github.com/repos/${UPSTREAM_REPO}/${endpoint}/${entry.number}`, {
		fetchImpl,
		headers: githubHeaders(),
	});
	const snapshot =
		entry.type === "pr"
			? {
					state: data.state,
					merged: Boolean(data.merged),
					draft: Boolean(data.draft),
					title: data.title,
					updatedAt: data.updated_at,
					comments: data.comments ?? 0,
					reviewComments: data.review_comments ?? 0,
					commits: data.commits ?? 0,
				}
			: {
					state: data.state,
					title: data.title,
					updatedAt: data.updated_at,
					comments: data.comments ?? 0,
				};
	return {
		number: entry.number,
		type: entry.type,
		label: entry.label,
		capabilities: entry.capabilities,
		title: data.title,
		state: data.state,
		merged: Boolean(data.merged),
		draft: Boolean(data.draft),
		updatedAt: data.updated_at,
		comments: data.comments ?? 0,
		reviewComments: data.review_comments ?? 0,
		commits: data.commits ?? 0,
		url: data.html_url,
		bodyExcerpt: excerpt(data.body, 600),
		snapshot,
	};
}

function mapOpenRelevant(issues, watchedNumbers) {
	const result = [];
	for (const issue of issues ?? []) {
		if (watchedNumbers.has(issue.number)) continue;
		const login = String(issue.user?.login ?? "");
		if (issue.user?.type === "Bot" || login.endsWith("[bot]")) continue;
		if (/^(?:test|docs|chore|ci)(?:\([^)]*\))?:/i.test(String(issue.title ?? ""))) continue;
		const capabilities = classifyCapabilities(`${issue.title ?? ""}\n${excerpt(issue.body, 600)}`);
		if (capabilities.length === 0) continue;
		const type = issue.pull_request ? "pr" : "issue";
		result.push({
			number: issue.number,
			type,
			title: issue.title,
			state: issue.state,
			updatedAt: issue.updated_at,
			comments: issue.comments ?? 0,
			url: issue.html_url,
			capabilities,
			bodyExcerpt: excerpt(issue.body, 400),
			snapshot: {
				title: issue.title,
				state: issue.state,
				updatedAt: issue.updated_at,
				comments: issue.comments ?? 0,
			},
		});
	}
	return result;
}

export async function collectSnapshot({ root = ROOT, fetchImpl = globalThis.fetch } = {}) {
	const installedVersion = readInstalledVersion(root);
	const watchedNumbers = new Set(WATCHED_ITEMS.map((entry) => entry.number));

	// 独立请求全部并行；commits 依赖安装版本发布日期，稍后单独发一次。
	const [npmMetadata, rawReleases, rawOpenIssues, ...watchedRaw] = await Promise.all([
		fetchJson(`https://registry.npmjs.org/${encodeURIComponent(NPM_PACKAGE)}`, {
			fetchImpl,
			headers: { Accept: "application/vnd.npm.install-v1+json" },
		}),
		fetchJson(`https://api.github.com/repos/${UPSTREAM_REPO}/releases?per_page=100`, { fetchImpl, headers: githubHeaders() }),
		fetchJson(`https://api.github.com/repos/${UPSTREAM_REPO}/issues?state=open&sort=updated&direction=desc&per_page=20`, { fetchImpl, headers: githubHeaders() }),
		...WATCHED_ITEMS.map((entry) => fetchWatchedItem(entry, { fetchImpl })),
	]);

	const releases = (rawReleases ?? []).map(normalizeRelease).filter(Boolean);
	const releasesByVersion = new Map(releases.map((release) => [release.version, release]));
	const latestVersion = typeof npmMetadata["dist-tags"]?.latest === "string" ? npmMetadata["dist-tags"].latest : installedVersion;
	const installedPublishedAt = await resolveInstalledPublishedAt({ installedVersion, releasesByVersion, fetchImpl });
	const latestPublishedAt = releasesByVersion.get(latestVersion)?.publishedAt ?? "";

	const rawCommits = await fetchJson(`https://api.github.com/repos/${UPSTREAM_REPO}/commits?path=packages/diffs&since=${encodeURIComponent(installedPublishedAt)}&per_page=100`, { fetchImpl, headers: githubHeaders() });
	const commits = (rawCommits ?? [])
		.map((entry) => {
			const message = String(entry.commit?.message ?? "");
			const title = message.split("\n")[0].trim();
			return {
				sha: entry.sha,
				shortSha: String(entry.sha ?? "").slice(0, 8),
				date: entry.commit?.committer?.date ?? entry.commit?.author?.date ?? "",
				title,
				url: entry.html_url,
				author: entry.author?.login ?? entry.commit?.author?.name ?? "",
				capabilities: classifyCapabilities(title),
			};
		})
		.filter((commit) => commit.sha && commit.title && !/^chore: (?:update|bump) @pierre\/diffs\b/i.test(commit.title));

	return {
		installedVersion,
		latestVersion,
		installedPublishedAt,
		latestPublishedAt,
		newVersions: mapNewVersions({ installedVersion, npmMetadata, releasesByVersion }),
		commits,
		watched: watchedRaw,
		openRelevant: mapOpenRelevant(rawOpenIssues, watchedNumbers),
	};
}

function sameSnapshot(a, b) {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** 只挑出相对上次状态新增/变化的条目；首次运行（previous=null）返回当前全量快照。 */
export function computeDelta(previous, current) {
	const seenVersions = new Set(previous?.seenReleaseVersions ?? []);
	const seenCommits = previous?.seenCommits ?? {};
	const seenWatched = previous?.seenWatched ?? {};
	const seenOpenRelevant = previous?.seenOpenRelevant ?? {};

	const newVersions = current.newVersions.filter((entry) => !seenVersions.has(entry.version));
	const newCommits = current.commits.filter((entry) => !Object.hasOwn(seenCommits, entry.sha));
	const watchedChanges = [];
	for (const item of current.watched) {
		const before = seenWatched[String(item.number)];
		if (!before || !sameSnapshot(before, item.snapshot)) watchedChanges.push({ item, previous: before ?? null });
	}
	const openChanges = [];
	for (const item of current.openRelevant) {
		const before = seenOpenRelevant[String(item.number)];
		if (!before || !sameSnapshot(before, item.snapshot)) openChanges.push({ item, previous: before ?? null });
	}
	const hasFindings = newVersions.length + newCommits.length + watchedChanges.length + openChanges.length > 0;
	return { newVersions, newCommits, watchedChanges, openChanges, hasFindings };
}

export function buildNextState(previous, current, now = new Date()) {
	const versionSet = new Set([...(previous?.seenReleaseVersions ?? []), ...current.newVersions.map((entry) => entry.version)]);
	const seenCommits = { ...(previous?.seenCommits ?? {}) };
	for (const commit of current.commits) seenCommits[commit.sha] = { date: commit.date, title: commit.title };
	const seenWatched = {};
	for (const item of current.watched) seenWatched[String(item.number)] = item.snapshot;
	const seenOpenRelevant = {};
	for (const item of current.openRelevant) seenOpenRelevant[String(item.number)] = item.snapshot;
	return {
		schema: 1,
		updatedAt: now.toISOString(),
		installedVersion: current.installedVersion,
		latestVersion: current.latestVersion,
		seenReleaseVersions: [...versionSet].sort(compareSemverSafe),
		seenCommits,
		seenWatched,
		seenOpenRelevant,
	};
}

function formatDate(iso) {
	if (!iso) return "未知时间";
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? String(iso) : date.toISOString().slice(0, 10);
}

function formatLocalDateTime(date) {
	const pad = (value) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function describeWatchedChange(previous, item) {
	if (!previous) return "首次纳入跟踪";
	const changes = [];
	for (const [key, label] of Object.entries(WATCHED_FIELD_LABELS)) {
		if (!(key in previous) && !(key in item.snapshot)) continue;
		if (previous[key] !== item.snapshot[key]) changes.push(`${label} ${previous[key]} → ${item.snapshot[key]}`);
	}
	return changes.join("；") || "有更新";
}

function describeWatchedStatus(item) {
	if (item.type === "pr") {
		const state = item.merged ? "merged" : item.state === "closed" ? "closed" : item.draft ? "draft" : item.state;
		return `${state} · 更新于 ${formatDate(item.updatedAt)} · 评论 ${item.comments} · 评审 ${item.reviewComments} · 提交 ${item.commits}`;
	}
	return `${item.state} · 更新于 ${formatDate(item.updatedAt)} · 评论 ${item.comments}`;
}

function indentBlock(text, prefix) {
	return text
		.split("\n")
		.map((line) => `${prefix}${line}`)
		.join("\n");
}

function capabilityLabels(keys) {
	return keys
		.map((key) => CAPABILITY_LABEL.get(key))
		.filter(Boolean)
		.join("、");
}

function commitReleaseLabel(commit, current) {
	if (current.latestVersion === current.installedVersion) return "未发布";
	if (current.latestPublishedAt && commit.date && commit.date <= current.latestPublishedAt) return `已随 ${current.latestVersion} 发布`;
	return "未发布";
}

function collectCapabilityHits(delta) {
	const hits = new Map(CAPABILITIES.map((cap) => [cap.key, []]));
	const add = (keys, label) => {
		for (const key of keys) {
			if (hits.has(key) && !hits.get(key).includes(label)) hits.get(key).push(label);
		}
	};
	for (const version of delta.newVersions) add(version.capabilities, `diffs-v${version.version}`);
	for (const commit of delta.newCommits) add(commit.capabilities, `commit ${commit.shortSha}`);
	for (const { item } of delta.watchedChanges) {
		const keys = new Set([...item.capabilities, ...classifyCapabilities(`${item.title}\n${item.bodyExcerpt}`)]);
		add([...keys], `${item.type === "pr" ? "PR" : "issue"} #${item.number}`);
	}
	for (const { item } of delta.openChanges) add(item.capabilities, `${item.type === "pr" ? "PR" : "issue"} #${item.number}`);
	return hits;
}

export function renderReport({ delta, current, generatedAt = new Date() }) {
	if (!delta.hasFindings) return "无发现\n";
	const lines = [];
	lines.push(`@pierre/diffs 上游巡检 · ${formatLocalDateTime(generatedAt)}`);
	lines.push(current.installedVersion === current.latestVersion ? `基线：已安装 ${current.installedVersion} · npm latest ${current.latestVersion}（已是最新）` : `基线：已安装 ${current.installedVersion} · npm latest ${current.latestVersion}（有新版本）`);

	if (delta.newVersions.length > 0) {
		lines.push("", "## 新版本");
		for (const version of delta.newVersions) {
			const matched = capabilityLabels(version.capabilities);
			const tags = version.prerelease ? `（${version.tag} 预发布）` : "";
			lines.push(`- diffs-v${version.version}${tags} · ${formatDate(version.publishedAt)}${matched ? ` · 匹配能力：${matched}` : ""}`);
			lines.push(`  ${version.url}`);
			if (version.bodyExcerpt) {
				lines.push("  发布说明：");
				lines.push(indentBlock(version.bodyExcerpt, "    "));
			}
		}
	}

	if (delta.newCommits.length > 0) {
		lines.push("", "## 新增上游提交（packages/diffs）");
		for (const commit of delta.newCommits) {
			const matched = capabilityLabels(commit.capabilities);
			lines.push(`- \`${commit.shortSha}\` · ${formatDate(commit.date)} · ${commit.title}（${commitReleaseLabel(commit, current)}）${matched ? ` · 匹配能力：${matched}` : ""}`);
			lines.push(`  ${commit.url}`);
		}
	}

	if (delta.watchedChanges.length > 0) {
		lines.push("", "## 跟踪项变化");
		for (const { item, previous } of delta.watchedChanges) {
			const kind = item.type === "pr" ? "PR" : "issue";
			lines.push(`- ${kind} #${item.number} ${item.title}（${item.label}）`);
			lines.push(`  当前：${describeWatchedStatus(item)}`);
			lines.push(`  变化：${describeWatchedChange(previous, item)}`);
			lines.push(`  ${item.url}`);
			if (item.bodyExcerpt) lines.push(`  摘要：${item.bodyExcerpt.replace(/\n+/g, " ")}`);
		}
	}

	if (delta.openChanges.length > 0) {
		lines.push("", "## 相关开放 PR/Issue（新增/更新）");
		for (const { item, previous } of delta.openChanges) {
			const kind = item.type === "pr" ? "PR" : "issue";
			const matched = capabilityLabels(item.capabilities);
			const change = previous ? "更新" : "新出现";
			lines.push(`- ${kind} #${item.number} ${item.title}（${change} · 更新于 ${formatDate(item.updatedAt)} · 评论 ${item.comments}）${matched ? ` · 匹配：${matched}` : ""}`);
			lines.push(`  ${item.url}`);
		}
	}

	lines.push("", "## 能力对应");
	const hits = collectCapabilityHits(delta);
	for (const cap of CAPABILITIES) {
		const matched = hits.get(cap.key) ?? [];
		lines.push(`- ${cap.label}：${matched.length > 0 ? matched.join("、") : "未命中"}`);
	}

	lines.push("", "## 建议");
	if (delta.newVersions.length > 0) {
		lines.push("- 有新版本：先读发布说明，按 docs/pierre-diffs-upstream-watch.md 对照表评估升级；升级后跑 `npm run typecheck` 与 `tests/pierre*.test.mjs`、`tests/editor*.test.mjs`、`tests/codeDiffViewCapabilities.test.mjs`。");
	}
	if (delta.watchedChanges.some(({ item }) => item.capabilities.includes("folding")) || delta.openChanges.some(({ item }) => item.capabilities.includes("folding"))) {
		lines.push("- 代码折叠有进展：复核 PR #999 / PR #1346 / issue #1146 的最新状态与评论；若已合并并随版本发布，评估用上游 folding / foldedRanges 替换或简化自建方案。");
	}
	if (delta.newCommits.length > 0 && delta.newVersions.length === 0) {
		lines.push("- 新增提交尚未随稳定版发布：关注后续 release，无需立即升级。");
	}
	lines.push("- 流程与能力对照表：docs/pierre-diffs-upstream-watch.md；手动复跑：`node scripts/checkPierreDiffsWatch.mjs`");
	return `${lines.join("\n")}\n`;
}

export function readState(path) {
	if (!existsSync(path)) return null;
	const parsed = JSON.parse(readFileSync(path, "utf8"));
	return parsed && typeof parsed === "object" ? parsed : null;
}

export function writeStateAtomic(path, state) {
	mkdirSync(dirname(path), { recursive: true });
	const temporary = `${path}.tmp-${process.pid}`;
	writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
	renameSync(temporary, path);
}

function parseArgs(argv) {
	const args = { all: false, noSave: false, json: false, help: false, state: null };
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--all") args.all = true;
		else if (arg === "--no-save") args.noSave = true;
		else if (arg === "--json") args.json = true;
		else if (arg === "--help" || arg === "-h") args.help = true;
		else if (arg === "--state") {
			const value = argv[++index];
			if (!value) throw new Error("--state 需要路径参数");
			args.state = value;
		} else {
			throw new Error(`未知参数：${arg}`);
		}
	}
	return args;
}

function printHelp() {
	console.log(`@pierre/diffs 上游巡检

用法：node scripts/checkPierreDiffsWatch.mjs [选项]

选项：
  --all            忽略历史状态，输出当前完整快照（会写入状态，除非同时 --no-save）
  --no-save        只检查不写状态文件
  --json           输出 JSON（调试/程序消费）
  --state <path>   指定状态文件（默认 .pi/pierre-diffs-watch-state.json）
  --help, -h       显示帮助

环境变量：GITHUB_TOKEN（可选，提高 GitHub API 配额；缺省时自动取本机 gh auth token）`);
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	if (args.help) {
		printHelp();
		return;
	}
	const statePath = resolve(args.state ?? process.env.PIERRE_WATCH_STATE ?? DEFAULT_STATE_PATH);
	const now = new Date();
	const current = await collectSnapshot({ root: ROOT });
	const previous = args.all ? null : readState(statePath);
	const delta = computeDelta(previous, current);
	const nextState = buildNextState(previous, current, now);
	if (!args.noSave) writeStateAtomic(statePath, nextState);
	if (args.json) {
		console.log(
			JSON.stringify(
				{
					generatedAt: now.toISOString(),
					installedVersion: current.installedVersion,
					latestVersion: current.latestVersion,
					delta,
				},
				null,
				2,
			),
		);
		return;
	}
	process.stdout.write(renderReport({ delta, current, generatedAt: now }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	main().catch((error) => {
		console.error(`[pierre-diffs-watch] ${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	});
}
