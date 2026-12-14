import { z } from "zod";
import type { PiPackageCatalog, PiPackageCatalogItem, PiPackageCatalogQuery } from "../../shared/types";
import type { CatalogFetcher } from "./piPackageCatalog";

const PAGE_SIZE = 50;
const SEARCH_SIZE = 250; // npm 单次搜索上限
const RESOURCE_TYPES = ["extension", "skill", "prompt", "theme"];
const searchResponse = z.object({ objects: z.array(z.unknown()).max(SEARCH_SIZE), total: z.number().int().nonnegative() });
const searchEntry = z.object({
	package: z.object({
		// 包名同时用于安装源、剪贴板命令及详情链接，只接受普通包名和 @scope/name。
		name: z
			.string()
			.max(214)
			.regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i),
		keywords: z.array(z.string()),
		description: z.string().nullish(),
		publisher: z.object({ username: z.string() }).nullish(),
		date: z.string().nullish(),
	}),
	downloads: z.object({ monthly: z.number().nonnegative() }).nullish(),
});

function parseEntry(value: unknown): PiPackageCatalogItem | undefined {
	const parsed = searchEntry.safeParse(value);
	if (!parsed.success) return;
	const { package: pkg, downloads } = parsed.data;
	const keywords = pkg.keywords.map((word) => word.toLowerCase());
	if (!keywords.includes("pi-package")) return;
	const types = RESOURCE_TYPES.filter((type) => keywords.includes(type) || keywords.includes(`pi-${type}`));
	const author = pkg.publisher?.username;
	const publishedAt = Date.parse(pkg.date ?? "");
	const npmUrl = `https://www.npmjs.com/package/${pkg.name}`;
	return {
		name: pkg.name,
		description: pkg.description ?? "",
		author,
		types,
		downloadsPerMonth: downloads?.monthly,
		publishedAt: Number.isFinite(publishedAt) ? publishedAt : undefined,
		searchText: [pkg.name, pkg.description, author, ...keywords].join(" ").toLowerCase(),
		installSource: `npm:${pkg.name}`,
		npmUrl,
		pageUrl: npmUrl,
	};
}

/** npm 搜索只按相关度排列自由文本，total 甚至对不存在的词也会返回全部 pi-package 数量。 */
export async function fetchNpmPackageCatalog(query: PiPackageCatalogQuery, fetchImpl: CatalogFetcher, signal: AbortSignal, now: () => number): Promise<PiPackageCatalog> {
	const page = query.page ?? 1;
	const offset = (page - 1) * PAGE_SIZE;
	const keywords = query.type && RESOURCE_TYPES.includes(query.type) ? `pi-package,${query.type}` : "pi-package";
	const text = `${query.query ?? ""} keywords:${keywords}`.trim();
	const params = new URLSearchParams({ text, size: String(query.query ? SEARCH_SIZE : PAGE_SIZE), from: String(query.query ? 0 : offset) });
	const response = await fetchImpl(`https://registry.npmjs.org/-/v1/search?${params}`, { signal, headers: { accept: "application/json" } });
	if (!response.ok) throw new Error(`npm package search failed with status ${response.status}`);
	const data = searchResponse.parse(JSON.parse(await response.text()));
	const terms = query.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
	const matches: PiPackageCatalogItem[] = [];
	for (const entry of data.objects) {
		const item = parseEntry(entry);
		if (!item || (query.type && !item.types.includes(query.type))) continue;
		if (terms.every((term) => item.searchText.includes(term))) matches.push(item);
	}
	const sortKey = query.sort === "recent" ? "publishedAt" : "downloadsPerMonth";
	matches.sort((a, b) => (b[sortKey] ?? 0) - (a[sortKey] ?? 0));
	// 浏览按 Registry 分页；有搜索词时只对本次候选中的真实命中分页。
	const total = query.query ? matches.length : data.total;
	const items = query.query ? matches.slice(offset, offset + PAGE_SIZE) : matches;
	return { source: "npm", generatedAt: now(), fromCache: false, items, page, pageSize: PAGE_SIZE, total, lastPage: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}
