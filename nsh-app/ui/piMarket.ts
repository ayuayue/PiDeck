import { tr } from './i18n';
import { ResourceMessageError } from './i18n/resources';
import type { NetworkReply } from "./network";

export interface MarketPackage {
  name: string;
  source: string;
  publisher: string;
  version: string;
  description: string;
  downloads: number;
  repo?: string;
}
export interface MarketResult { packages: MarketPackage[]; warning?: string }

const npmSpec = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[a-z0-9][a-z0-9._-]*)?$/i;
const clean = (s: unknown) => typeof s === "string" ? s.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, 400) : "";

export function directPackage(input: string): MarketPackage | undefined {
  const value = input.trim().replace(/^https:\/\/www.npmjs.com\/package\//, "npm:");
  if (!value || value.length > 230 || value.includes("..")) return;
  const git = /^(?:git:|https:\/\/)?github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?(?:@([\w.-]+))?\/?$/i.exec(value);
  const spec = value.replace(/^npm:/, "");
  if (!git && !npmSpec.test(spec)) return;
  const repo = git ? `https://github.com/${git[1]}` : undefined;
  const source = git ? `git:github.com/${git[1]}${git[2] ? `@${git[2]}` : ""}` : `npm:${spec}`;
  return { source, name: git ? git[1] : spec, repo, publisher: git ? "GitHub" : "npm", version: "", downloads: 0,
    get description() { return tr("直接安装 · 未验证此来源是否为 Pi 包，请先核对来源。"); } };
}

interface NpmPage {
  total: number;
  objects: { downloads?: { monthly?: number }; package?: {
    name?: string; version?: string; description?: string; keywords?: string[];
    publisher?: { username?: string }; links?: { repository?: string };
  } }[];
}

export function marketPage(data: NpmPage): MarketPackage[] {
  if (!Array.isArray(data?.objects)) throw new ResourceMessageError(() => tr("npm 返回格式异常"));
  const packages: MarketPackage[] = [];
  for (const item of data.objects) {
    const pkg = item?.package;
    const name = pkg?.name;
    if (!pkg || typeof name !== "string" || !npmSpec.test(name) || name.indexOf("@", 1) >= 0 || name.includes("..") ||
      !Array.isArray(pkg.keywords) || !pkg.keywords.includes("pi-package")) continue;
    const url = clean(pkg.links?.repository).replace(/^git\+/, "").replace(/^git:\/\//, "https://").replace(/\.git$/, "");
    packages.push({ name, source: `npm:${name}`, publisher: clean(pkg.publisher?.username), version: clean(pkg.version),
      description: clean(pkg.description), downloads: Number(item.downloads?.monthly) || 0,
      repo: /^https:\/\/(github.com|gitlab.com|bitbucket.org)\/[\w.-]+\/[\w.-]+\/?$/.test(url) ? url : undefined });
  }
  return packages;
}

type MarketGet = (url: string) => Promise<NetworkReply>;
async function page(get: MarketGet, q: string, size: number, from = 0) {
  const text = encodeURIComponent(`keywords:pi-package ${q}`.trim());
  const response = await get(`https://registry.npmjs.org/-/v1/search?text=${text}&size=${size}&from=${from}`);
  if (response.status !== 200) throw new Error(`npm HTTP ${response.status}`);
  const data: NpmPage = JSON.parse(response.text);
  return { packages: marketPage(data), total: data.total };
}

let popular: { at: number; packages: MarketPackage[] } | undefined;
export async function searchPiMarket(get: MarketGet, query: string, refresh = false): Promise<MarketResult> {
  const q = query.trim().toLowerCase();
  const direct = directPackage(query);
  // Never pass Git URLs, npm specs or pasted credentials to registry search.
  if (direct && (direct.repo || /^(npm:|https:)/.test(q) || q.indexOf("@", 1) >= 0)) return { packages: [direct] };
  if (/[:?&#\\]|:\/\//.test(q) || q.length > 150) throw new ResourceMessageError(() => tr("请输入关键词、npm 包名或公开的 GitHub 仓库地址"));
  let incomplete = false;
  let found: MarketPackage[] = [];
  try {
    if (!q && (refresh || !popular || Date.now() - popular.at > 6 * 3600000)) {
      const first = await page(get, "", 250);
      found = first.packages;
      if (first.total > 250) found = found.concat((await page(get, "", 250, 250)).packages);
      // 第二页失败时仍展示第一页，但不能把不完整的结果缓存六小时。
      popular = { at: Date.now(), packages: found };
      found = [];
    } else if (q) found = (await page(get, q, 100)).packages;
  } catch {
    incomplete = true;
  }
  const cached = (popular?.packages ?? []).filter(p => `${p.name} ${p.publisher} ${p.description}`.toLowerCase().includes(q));
  const packages = [...new Map([...cached, ...found].map(p => [p.name, p])).values()]
    .sort((a, b) => Number(b.name === q) - Number(a.name === q) || b.downloads - a.downloads);
  if (direct && !packages.length) packages.push(direct);
  return { packages, get warning() { return incomplete ? tr("无法完整读取 npm，请检查网络后重试。") : ""; } };
}
