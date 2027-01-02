import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const probe = loadTsCommonJs("src/main/config/providerUsageProbe.ts");

const ensureVersion = (url) => {
	// 与 baseUrlPath.ensureOpenAiVersionPath 相同的语义：根路径补 /v1、已含 /v1 不动。
	if (url.includes("/v1")) return url;
	return `${url.replace(/\/+$/, "")}/v1`;
};

test("candidateApplies 命中 opencode 网关（zen 与 inference 两种 host 路径）", () => {
	const cand = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains && c.baseUrlContains.some((n) => n.includes("opencode")));
	assert.ok(cand, "候选表应包含 opencode 适配器");
	assert.equal(probe.candidateApplies(cand, "https://opencode.ai/zen/go/v1/", "openai-completions"), true);
	// pi-ai 1.3.0 起 catalog 把该网关写成 opencode.ai/inference，catalog 兜底的端点必须同样命中。
	assert.equal(probe.candidateApplies(cand, "https://opencode.ai/inference/go/v1", "openai-completions"), true);
	assert.equal(probe.candidateApplies(cand, "https://opencode.ai/inference/v1/", "openai-completions"), true);
	assert.equal(probe.candidateApplies(cand, "https://api.openai.com/v1", "openai-completions"), false);
});

test("usageProbeUrls 生成版本化与原样两条去重路径", () => {
	const cand = probe.USAGE_PROBE_CANDIDATES[0];
	const urls = probe.usageProbeUrls(cand, "https://opencode.ai/zen/go/v1/", ensureVersion);
	// 两条尝试：版本化后 /usage，原样 /usage。版本化已是 /v1 → 两者一致去重。
	assert.ok(urls.length >= 1 && urls.length <= 2);
	assert.ok(urls.some((u) => u.endsWith("/usage")));
	// 含 /v1 版本化前缀
	assert.ok(urls.some((u) => u.includes("/v1/usage")));
});

test("parseUsageResponseBody 解析 rolling/weekly/monthly 三档百分比", () => {
	const body = {
		usage: {
			rolling: { status: "ok", percent: 0, resetsAt: "2026-01-01T00:00:00Z" },
			weekly: { percent: 18 },
			monthly: { percent: 68 },
			ignored: { foo: 1 },
		},
	};
	const res = probe.parseUsageResponseBody(body, "{}");
	assert.equal(res.matched, true);
	assert.equal(res.periods.rolling.percent, 0);
	assert.equal(res.periods.rolling.status, "ok");
	assert.equal(res.periods.weekly.percent, 18);
	assert.equal(res.periods.monthly.percent, 68);
	assert.equal(res.periods.ignored, undefined);
});

test("parseUsageResponseBody 无 usage 字段时不匹配并保留 raw", () => {
	const res = probe.parseUsageResponseBody({ foo: 1 }, "RAW_TEXT");
	assert.equal(res.matched, false);
	assert.equal(res.raw, "RAW_TEXT");
});

test("parseUsageResponseBody 非对象/空体不命中", () => {
	assert.equal(probe.parseUsageResponseBody(null, "x").matched, false);
	assert.equal(probe.parseUsageResponseBody("str", "x").matched, false);
	assert.equal(probe.parseUsageResponseBody([], "x").matched, false);
});

test("parseUsageResponseBody percent 非数字时退化 raw", () => {
	const res = probe.parseUsageResponseBody({ usage: { monthly: { percent: "68%" } } }, "RAW");
	assert.equal(res.matched, false);
	assert.equal(res.raw, "RAW");
});
test("真实 opencode-go /v1/usage 响应形状可解析出三档", () => {
	const real = {
		usage: {
			rolling: { status: "ok", percent: 0, resetsAt: "2025-06-01T00:00:00.000Z" },
			weekly: { percent: 18, status: "ok" },
			monthly: { percent: 68, resetsAt: "2025-07-01T00:00:00.000Z" },
		},
	};
	const parsed = probe.parseUsageResponseBody(real, JSON.stringify(real));
	assert.equal(parsed.matched, true);
	assert.equal(parsed.periods.rolling.percent, 0);
	assert.equal(parsed.periods.rolling.status, "ok");
	assert.equal(parsed.periods.weekly.percent, 18);
	assert.equal(parsed.periods.monthly.percent, 68);
	assert.equal(parsed.periods.monthly.resetsAt, "2025-07-01T00:00:00.000Z");
});

test("候选表首个条目的 URL 生成命中 /usage", () => {
	const cand = probe.USAGE_PROBE_CANDIDATES[0];
	const urls = probe.usageProbeUrls(cand, "https://opencode.ai/zen/go/v1/", ensureVersion);
	assert.ok(urls.some((u) => u.endsWith("/usage")));
});

test("getByPath 支持点号/下标混合路径", () => {
	const body = { data: { balance: 12.5 }, balance_infos: [{ currency: "CNY", total_balance: "110.00" }] };
	assert.equal(probe.getByPath(body, "data.balance"), 12.5);
	assert.equal(probe.getByPath(body, "balance_infos[0].total_balance"), "110.00");
	assert.equal(probe.getByPath(body, "balance_infos[0].currency"), "CNY");
	assert.equal(probe.getByPath(body, "data.missing"), undefined);
	assert.equal(probe.getByPath(body, "balance_infos[5].x"), undefined);
	assert.equal(probe.getByPath(null, "a.b"), undefined);
	assert.equal(probe.getByPath(body, ""), undefined);
});

test("toNumber 兼容数字与数字字符串", () => {
	assert.equal(probe.toNumber(110), 110);
	assert.equal(probe.toNumber("110.00"), 110);
	assert.equal(probe.toNumber(" 12.5 "), 12.5);
	assert.equal(probe.toNumber("abc"), undefined);
	assert.equal(probe.toNumber(""), undefined);
	assert.equal(probe.toNumber(null), undefined);
	assert.equal(probe.toNumber(Number.NaN), undefined);
});

test("buildProbeHeaders 缺省补 Bearer，自定义 Authorization 覆盖，{{apiKey}} 替换", () => {
	const j = (v) => JSON.stringify(v);
	assert.equal(j(probe.buildProbeHeaders(undefined, "sk-1")), j({ Authorization: "Bearer sk-1" }));
	assert.equal(j(probe.buildProbeHeaders({}, "sk-1")), j({ Authorization: "Bearer sk-1" }));
	assert.equal(j(probe.buildProbeHeaders({ Authorization: "Bearer {{apiKey}}" }, "sk-2")), j({ Authorization: "Bearer sk-2" }));
	assert.equal(j(probe.buildProbeHeaders({ "X-API-Key": "{{apiKey}}" }, "sk-3")), j({ Authorization: "Bearer sk-3", "X-API-Key": "sk-3" }));
	// 空 key 时缺省 Bearer 不生成（上层会快速失败），但显式占位仍替换成空串
	assert.equal(j(probe.buildProbeHeaders(undefined, "")), j({}));
});

test("buildProbeHeaders noBearer 时不自动补 Bearer，显式 Authorization 仍保留", () => {
	const j = (v) => JSON.stringify(v);
	// 用户探针 skipBearer（如 Cookie 登录态接口，自动补 Bearer 会触发双凭证冲突）
	assert.equal(j(probe.buildProbeHeaders({ Cookie: "sid=1; tok=2" }, "sk-1", { noBearer: true })), j({ Cookie: "sid=1; tok=2" }));
	// noBearer 不影响显式 Authorization（调用方显式声明时以显式为准）
	assert.equal(j(probe.buildProbeHeaders({ Authorization: "Bearer custom" }, "sk-1", { noBearer: true })), j({ Authorization: "Bearer custom" }));
	// 不带 noBearer 保持历史行为（无 Authorization 时仍补）
	const withBearer = probe.buildProbeHeaders({ Cookie: "sid=1" }, "sk-1");
	assert.equal(withBearer.Cookie, "sid=1");
	assert.equal(withBearer.Authorization, "Bearer sk-1");
});

test("parseUsageResponseBody 解析 balance 形态", () => {
	const res = probe.parseUsageResponseBody({ balance_infos: [{ currency: "CNY", total_balance: "110.00" }] }, "{}", { kind: "balance", valuePath: "balance_infos[0].total_balance", currencyPath: "balance_infos[0].currency" });
	assert.equal(res.matched, true);
	assert.equal(res.kind, "balance");
	assert.equal(res.balance.value, 110);
	assert.equal(res.balance.currency, "CNY");
});

test("parseUsageResponseBody balance 取不到数值时退化 raw", () => {
	const res = probe.parseUsageResponseBody({ balance_infos: [] }, "RAW", { kind: "balance", valuePath: "balance_infos[0].total_balance" });
	assert.equal(res.matched, false);
	assert.equal(res.raw, "RAW");
});

test("parseUsageResponseBody 解析 credits 形态，remaining 自动 total-used 反推", () => {
	const res = probe.parseUsageResponseBody({ data: { total_credits: 100, total_usage: 42.5 } }, "{}", { kind: "credits", totalPath: "data.total_credits", usedPath: "data.total_usage" });
	assert.equal(res.matched, true);
	assert.equal(res.kind, "credits");
	assert.equal(res.credits.total, 100);
	assert.equal(res.credits.used, 42.5);
	assert.equal(res.credits.remaining, 57.5);
});

test("parseUsageResponseBody credits 显式 remainingPath 优先", () => {
	const res = probe.parseUsageResponseBody({ data: { total: 100, used: 42.5, remaining: 60 } }, "{}", { kind: "credits", totalPath: "data.total", usedPath: "data.used", remainingPath: "data.remaining" });
	assert.equal(res.credits.remaining, 60);
});

test("内置候选包含 DeepSeek balance 与 opencode periods", () => {
	const opencode = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.some((n) => n.startsWith("opencode.ai/")));
	const deepseek = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.deepseek.com"));
	assert.ok(opencode);
	assert.ok(deepseek);
	// 1.3.0 的 host 改名不能把旧路径的匹配挤掉（用户 models.json / DSH 侧仍是 zen）。
	assert.ok(opencode.baseUrlContains.includes("opencode.ai/zen"));
	assert.ok(opencode.baseUrlContains.includes("opencode.ai/inference"));
	assert.equal(deepseek.parse.kind, "balance");
});

test("内置候选包含 OpenRouter、Kimi For Coding 与 Moonshot balance", () => {
	const openrouter = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("openrouter.ai"));
	const moonshot = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.moonshot.ai"));
	const kimi = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.kimi.com"));
	assert.ok(openrouter);
	assert.ok(moonshot);
	assert.ok(kimi, "候选表应包含 Kimi For Coding 适配器");
	assert.equal(openrouter.parse.kind, "credits");
	assert.equal(openrouter.path, "/key");
	assert.equal(moonshot.parse.kind, "balance");
	assert.equal(kimi.parse.kind, "custom");
	assert.equal(kimi.parse.resolver, "kimi-credits");
});

test("Kunavo 官方基址优先使用同源 /v1/balance，保留通用 /usage 兜底", () => {
	for (const root of ["https://api.kunavo.com", "https://api.kunavo.com/", "https://api.kunavo.com/v1", "https://api.kunavo.com/v1/"]) {
		const applicable = probe.USAGE_PROBE_CANDIDATES.filter((c) => probe.candidateApplies(c, root, "openai-completions"));
		assert.equal(applicable[0].templateId, "kunavo-balance");
		assert.deepEqual(Array.from(probe.usageProbeUrls(applicable[0], root, ensureVersion)), ["https://api.kunavo.com/v1/balance"]);
		assert.equal(applicable.at(-1).path, "/usage");
	}
});

test("Kunavo 探针不匹配其他源、代理路径或明文连接，按模板 ID 测试也不生成请求地址", () => {
	const candidate = probe.USAGE_PROBE_CANDIDATES.find((c) => c.templateId === "kunavo-balance");
	for (const root of ["https://api.kunavo.com.example.org/v1", "https://example.org/api.kunavo.com/v1", "https://api.kunavo.com/proxy/v1", "http://api.kunavo.com/v1", "https://api.kunavo.com:9443/v1"]) {
		assert.equal(probe.candidateApplies(candidate, root, "openai-completions"), false);
		assert.equal(probe.usageProbeUrls(candidate, root, ensureVersion).length, 0);
	}
});

test("Kunavo 显示已扣预留的美元钱包余额，零余额与缺失字段分开处理", () => {
	const { parse } = probe.USAGE_PROBE_CANDIDATES.find((c) => c.templateId === "kunavo-balance");
	const read = (body) => probe.parseUsageResponseBody(body, "RAW", parse);
	const wallet = { balance_usd: 12.5, reserved_usd: 3.06, available_usd: 9.44, api_key: { monthly_limit: { remaining_usd: 0 } } };
	assert.deepEqual(structuredClone(read(wallet)), { matched: true, kind: "balance", balance: { value: 9.44, currency: "USD" } });
	assert.deepEqual(structuredClone(read({ available_usd: 0 }).balance), { value: 0, currency: "USD" });
	for (const body of [{ balance_usd: 12.5 }, { available_usd: null }, { available_usd: false }, { available_usd: "unknown" }]) {
		assert.equal(read(body).matched, false);
	}
});

test("OpenRouter 候选：普通 inference key 走 /api/v1/key 而非 /credits", () => {
	const cand = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("openrouter.ai"));
	// /credits 需要 Management key，已改用 /key（普通 key 即可用）
	assert.notEqual(cand.path, "/credits");
	assert.equal(cand.parse.totalPath, "data.limit");
	assert.equal(cand.parse.usedPath, "data.usage");
	assert.equal(cand.parse.remainingPath, "data.limit_remaining");
});

test("OpenRouter 候选解析真实 /api/v1/key 响应，remaining 直接用 API 给的值", () => {
	const cand = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("openrouter.ai"));
	assert.equal(probe.candidateApplies(cand, "https://openrouter.ai/api/v1", "openai-completions"), true);
	assert.equal(probe.candidateApplies(cand, "https://api.deepseek.com", "openai-completions"), false);
	const res = probe.parseUsageResponseBody({ data: { limit: 100, usage: 25.5, limit_remaining: 74.5, limit_reset: "monthly" } }, "{}", cand.parse);
	assert.equal(res.matched, true);
	assert.equal(res.kind, "credits");
	assert.equal(res.credits.total, 100);
	assert.equal(res.credits.used, 25.5);
	// remaining 采信 API 返回的 limit_remaining，不反推
	assert.equal(res.credits.remaining, 74.5);
});

test("OpenRouter 免费层 limit/limit_remaining 为 null 时仍命中（仅 used）", () => {
	const cand = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("openrouter.ai"));
	const res = probe.parseUsageResponseBody({ data: { limit: null, usage: 3.2, limit_remaining: null } }, "{}", cand.parse);
	// total/remaining 都取不到，但 used 有值 → 仍命中小数余额展示，不整体退化 raw
	assert.equal(res.matched, true);
	assert.equal(res.credits.total, undefined);
	assert.equal(res.credits.used, 3.2);
	assert.equal(res.credits.remaining, undefined);
});

test("Kimi For Coding 候选：命中 api.kimi.com，解析真实 /usages 响应", () => {
	const kimi = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.kimi.com"));
	assert.equal(kimi.path, "/usages");
	assert.equal(probe.candidateApplies(kimi, "https://api.kimi.com/coding/v1", "openai-completions"), true);
	assert.equal(probe.candidateApplies(kimi, "https://api.moonshot.ai/v1", "openai-completions"), false);
	const res = probe.parseUsageResponseBody({ usage: { limit: "2048", used: "214", remaining: "1834", resetTime: "2026-01-09T15:23:13Z" } }, "{}", kimi.parse);
	assert.equal(res.matched, true);
	assert.equal(res.kind, "credits");
	assert.equal(res.credits.total, 2048);
	assert.equal(res.credits.used, 214);
	// remainingPath 命中 → 直接用 usage.remaining（字符串数字也会被 toNumber 收窄）
	assert.equal(res.credits.remaining, 1834);
});

test("Kimi For Coding：多窗口 limits(5小时)+usage(周)+totalQuota(月)+booster 解析完整性", () => {
	const kimi = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.kimi.com"));
	const rawBody = {
		limits: [
			{
				window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
				detail: { limit: 100, used: 20, remaining: 80, resetTime: "2026-03-31T05:00:00Z" },
			},
		],
		usage: {
			limit: 1000,
			used: 350,
			remaining: 650,
			resetTime: "2026-04-05T00:00:00Z",
		},
		totalQuota: {
			limit: 100,
			remaining: 99,
		},
		boosterWallet: {
			balance: { type: "BOOSTER", amount: "5000000", amountLeft: "2000000" },
			monthlyUsed: { currency: "CNY", priceInCents: 1500 },
			monthlyChargeLimit: { currency: "CNY", priceInCents: 5000 },
			monthlyChargeLimitEnabled: true,
		},
	};

	const res = probe.parseUsageResponseBody(rawBody, JSON.stringify(rawBody), kimi.parse);
	assert.equal(res.matched, true);
	assert.equal(res.kind, "credits");

	// windows 应包含 fiveHour、weekly、monthly
	const windows = res.credits.windows;
	assert.ok(Array.isArray(windows));
	assert.equal(windows.length, 3);

	const fiveHour = windows.find((w) => w.key === "fiveHour");
	assert.ok(fiveHour, "应提取 5小时滚动限制");
	assert.equal(fiveHour.total, 100);
	assert.equal(fiveHour.used, 20);
	assert.equal(fiveHour.remaining, 80);

	const weekly = windows.find((w) => w.key === "weekly");
	assert.ok(weekly, "应提取周额度限制");
	assert.equal(weekly.total, 1000);
	assert.equal(weekly.used, 350);
	assert.equal(weekly.remaining, 650);

	const monthly = windows.find((w) => w.key === "monthly");
	assert.ok(monthly, "应提取月度会员限制");
	assert.equal(monthly.total, 100);
	assert.equal(monthly.used, 1);
	assert.equal(monthly.remaining, 99);

	// boosterWallet 独立解析
	assert.ok(res.booster);
	assert.equal(res.booster.balance, 0.02); // 2000000 / 1000000 / 100 = 0.02 元
	assert.equal(res.booster.currency, "CNY");
	assert.equal(res.booster.monthlyUsed, 15); // 1500 cents = 15 元
	assert.equal(res.booster.monthlyChargeLimit, 50); // 5000 cents = 50 元
});

test("Kimi For Coding：字段漂移下只给 limit+remaining 或 limit+used 都能解析", () => {
	const kimi = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.kimi.com"));
	// 漂移形态 A：没有 used，只有 remaining
	const onlyRemaining = probe.parseUsageResponseBody({ usage: { limit: "100", remaining: "74" } }, "{}", kimi.parse);
	assert.equal(onlyRemaining.matched, true);
	assert.equal(onlyRemaining.credits.total, 100);
	assert.equal(onlyRemaining.credits.used, undefined);
	assert.equal(onlyRemaining.credits.remaining, 74);
	// 漂移形态 B：只有 used，remaining 由 total-used 反推
	const onlyUsed = probe.parseUsageResponseBody({ usage: { limit: "100", used: "40" } }, "{}", kimi.parse);
	assert.equal(onlyUsed.matched, true);
	assert.equal(onlyUsed.credits.total, 100);
	assert.equal(onlyUsed.credits.used, 40);
	assert.equal(onlyUsed.credits.remaining, 60);
});

test("Kimi For Coding：boosterWallet 带独立货币字段不干扰主额度解析", () => {
	const kimi = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.kimi.com"));
	// boosterWallet 是独立 Boost 点数货币，主额度 usage 之外；确认解析只取 usage.*
	const res = probe.parseUsageResponseBody(
		{
			usage: { limit: "1000", used: "100", resetTime: "2026-02-01T00:00:00Z" },
			boosterWallet: { balance: { type: "BOOSTER", amount: "5000000", amountLeft: "1000000" } },
		},
		"{}",
		kimi.parse,
	);
	assert.equal(res.matched, true);
	assert.equal(res.credits.total, 1000);
	assert.equal(res.credits.used, 100);
	assert.equal(res.credits.remaining, 900);
});

test("Moonshot 候选国内/国际 baseUrl 都命中，解析真实 balance 响应（无币种）", () => {
	const cand = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.moonshot.ai"));
	assert.equal(probe.candidateApplies(cand, "https://api.moonshot.ai/v1", "openai-completions"), true);
	assert.equal(probe.candidateApplies(cand, "https://api.moonshot.cn/v1", "openai-completions"), true);
	assert.equal(probe.candidateApplies(cand, "https://api.openai.com/v1", "openai-completions"), false);
	const res = probe.parseUsageResponseBody({ code: 0, data: { available_balance: 12.34, voucher_balance: 2.0, cash_balance: 10.34 } }, "{}", cand.parse);
	assert.equal(res.matched, true);
	assert.equal(res.kind, "balance");
	assert.equal(res.balance.value, 12.34);
	assert.equal(res.balance.currency, undefined);
});

test("内置候选包含通用 OpenAI /usage 兑底候选（不限 baseUrl，仅限 OpenAI 协议）", () => {
	const generic = probe.USAGE_PROBE_CANDIDATES.find((c) => c.path === "/usage" && c.apiTypes);
	assert.ok(generic, "候选表应包含通用 OpenAI /usage 候选");
	assert.equal(generic.baseUrlContains, undefined);
	assert.ok(generic.apiTypes.includes("openai-completions"));
	assert.ok(generic.apiTypes.includes("openai-responses"));
	assert.ok(generic.apiTypes.includes("openai-codex-responses"));
	assert.equal(generic.parse.kind, "balance");
	assert.equal(generic.parse.valuePath, "balance");
	assert.equal(generic.parse.currencyPath, "unit");
});

test("通用 OpenAI /usage 候选：任意 OpenAI 协议 baseUrl 命中，非 OpenAI 协议不命中", () => {
	const generic = probe.USAGE_PROBE_CANDIDATES.find((c) => c.path === "/usage" && c.apiTypes);
	assert.equal(probe.candidateApplies(generic, "https://open.mwy.asia/v1", "openai-responses"), true);
	assert.equal(probe.candidateApplies(generic, "https://any-gateway.example.com/v1", "openai-completions"), true);
	assert.equal(probe.candidateApplies(generic, "https://api.anthropic.com", "anthropic-messages"), false);
	assert.equal(probe.candidateApplies(generic, "https://generativelanguage.googleapis.com", "google-generative-ai"), false);
});

test("通用 OpenAI /usage 候选解析真实 /usage 响应（balance+unit）", () => {
	const generic = probe.USAGE_PROBE_CANDIDATES.find((c) => c.path === "/usage" && c.apiTypes);
	const res = probe.parseUsageResponseBody({ balance: 1.69525969, unit: "USD", planName: "钱包余额", remaining: 1.69525969 }, "{}", generic.parse);
	assert.equal(res.matched, true);
	assert.equal(res.kind, "balance");
	assert.equal(res.balance.value, 1.69525969);
	assert.equal(res.balance.currency, "USD");
});

test("智谱 GLM 候选：rootPath 挂 host 根、在通用 OpenAI 候选之前", () => {
	const zhipu = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("open.bigmodel.cn"));
	assert.ok(zhipu, "候选表应包含智谱适配器");
	assert.equal(zhipu.path, "/api/monitor/usage/quota/limit");
	assert.equal(zhipu.rootPath, true);
	// 认证是裸 apiKey（不带 Bearer 前缀，智谱监控 API 要求）
	assert.equal(zhipu.headers.Authorization, "{{apiKey}}");
	assert.equal(zhipu.parse.kind, "credits");
	assert.equal(zhipu.parse.totalPath, "data.limits[0].usage");
	assert.equal(zhipu.parse.usedPath, "data.limits[0].currentValue");
	// 必须排在通用 OpenAI /usage 候选之前，避免被兜底候选半路劫走
	const zhipuIdx = probe.USAGE_PROBE_CANDIDATES.indexOf(zhipu);
	const genericIdx = probe.USAGE_PROBE_CANDIDATES.findIndex((c) => c.path === "/usage" && c.apiTypes);
	assert.ok(zhipuIdx >= 0 && genericIdx > zhipuIdx, "智谱候选应先于通用 OpenAI 候选");
});

test("智谱候选命中 open.bigmodel.cn 的 OpenAI/Anthropic 两种 base，不误伤其它域名", () => {
	const zhipu = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("open.bigmodel.cn"));
	assert.equal(probe.candidateApplies(zhipu, "https://open.bigmodel.cn/api/paas/v4/", "openai-completions"), true);
	assert.equal(probe.candidateApplies(zhipu, "https://open.bigmodel.cn/api/anthropic", "anthropic-messages"), true);
	assert.equal(probe.candidateApplies(zhipu, "https://api.deepseek.com", "openai-completions"), false);
	assert.equal(probe.candidateApplies(zhipu, "https://openrouter.ai/api/v1", "openai-completions"), false);
});

test("智谱候选追加 api.z.ai 国际版 origin，同样命中根路径监控端点", () => {
	const zhipu = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("open.bigmodel.cn"));
	// api.z.ai 是 GLM Coding Plan 国际版 origin，与 open.bigmodel.cn 同一监控 API
	assert.ok(zhipu.baseUrlContains.includes("api.z.ai"), "候选 baseUrlContains 应包含 api.z.ai");
	assert.equal(probe.candidateApplies(zhipu, "https://api.z.ai/api/paas/v4/", "openai-completions"), true);
	// rootPath 只取 origin，拼接出 api.z.ai 的监控端点而非 /api/paas/v4 兼容路径
	const urls = probe.usageProbeUrls(zhipu, "https://api.z.ai/api/paas/v4/", ensureVersion);
	assert.equal(urls.length, 1);
	assert.equal(urls[0], "https://api.z.ai/api/monitor/usage/quota/limit");
});

test("usageProbeUrls rootPath：只取 baseUrl origin，不拼 /api/paas/v4 路径段", () => {
	const zhipu = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("open.bigmodel.cn"));
	const urls = probe.usageProbeUrls(zhipu, "https://open.bigmodel.cn/api/paas/v4/", ensureVersion);
	// loadTsCommonJs 经 vm.runInNewContext 执行，返回跨 realm 的 Array，deepStrictEqual
	// 会因原型不同误报 "same structure but not reference-equal"，故逐元素断言
	assert.equal(urls.length, 1);
	assert.equal(urls[0], "https://open.bigmodel.cn/api/monitor/usage/quota/limit");
});

test("智谱真实响应样例解析为 credits（usage=总配额、currentValue=已用、剩余反推、双窗口齐全）", () => {
	const zhipu = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("open.bigmodel.cn"));
	const res = probe.parseUsageResponseBody(
		{
			code: 200,
			msg: "success",
			success: true,
			data: {
				limits: [
					{ type: "CREDIT_LIMIT", unit: 3, number: 5, usage: 10000000, currentValue: 500000, percentage: 5, nextResetTime: 1706200000000 },
					{ type: "CREDIT_LIMIT", unit: 6, number: 1, usage: 100000, currentValue: 20000, percentage: 20 },
				],
			},
		},
		"{}",
		zhipu.parse,
	);
	assert.equal(res.matched, true);
	assert.equal(res.kind, "credits");
	// 主值 = limits[0]（5h 滚动窗）：usage=总配额、currentValue=已用、剩余反推
	assert.equal(res.credits.total, 10000000);
	assert.equal(res.credits.used, 500000);
	// remaining 由 total-used 反推，不采信 percentage（那只是展示百分比）
	assert.equal(res.credits.remaining, 9500000);
	// 双窗口并列：5h 窗 + 周窗各自独立解析（周窗 currentValue=20000 / usage=100000）；
	// loadTsCommonJs 经 vm 执行跨 realm，对象原型不同，deepEqual 会误报，故逐字段断言
	assert.equal(res.credits.windows.length, 2);
	assert.equal(res.credits.windows[0].key, "fiveHour");
	assert.equal(res.credits.windows[0].total, 10000000);
	assert.equal(res.credits.windows[0].used, 500000);
	assert.equal(res.credits.windows[0].remaining, 9500000);
	assert.equal(res.credits.windows[1].key, "weekly");
	assert.equal(res.credits.windows[1].total, 100000);
	assert.equal(res.credits.windows[1].used, 20000);
	assert.equal(res.credits.windows[1].remaining, 80000);
});

test("智谱响应缺周窗条目时 windows 只给 5h 一条，主值仍正常", () => {
	const zhipu = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("open.bigmodel.cn"));
	const res = probe.parseUsageResponseBody({ data: { limits: [{ type: "CREDIT_LIMIT", unit: 3, number: 5, usage: 2000, currentValue: 1145 }] } }, "{}", zhipu.parse);
	assert.equal(res.matched, true);
	assert.equal(res.credits.total, 2000);
	// 单窗：windows 只含 5h，周窗缺值被跳过而不是使整条解析失败
	assert.equal(res.credits.windows.length, 1);
	assert.equal(res.credits.windows[0].key, "fiveHour");
});

test("智谱 MCP 月度额度窗口：按 type=TIME_LIMIT 遍历匹配，与 5h/周窗并存", () => {
	const zhipu = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("open.bigmodel.cn"));
	const res = probe.parseUsageResponseBody(
		{
			data: {
				limits: [
					{ type: "TIME_LIMIT", usage: 300, currentValue: 120, usageDetails: [{ modelCode: "glm-4.5", usage: 60 }] },
					{ type: "CREDIT_LIMIT", unit: 3, number: 5, usage: 10000000, currentValue: 500000 },
					{ type: "CREDIT_LIMIT", unit: 6, number: 1, usage: 100000, currentValue: 20000 },
				],
			},
		},
		"{}",
		zhipu.parse,
	);
	assert.equal(res.matched, true);
	assert.equal(res.credits.windows.length, 3);
	const byKey = Object.fromEntries(res.credits.windows.map((w) => [w.key, w]));
	// MCP 月额度（TIME_LIMIT）：usage=总配额、currentValue=已用
	assert.equal(byKey.mcpMonthly.total, 300);
	assert.equal(byKey.mcpMonthly.used, 120);
	assert.equal(byKey.mcpMonthly.remaining, 180);
	// 5h 窗与周窗仍按 unit 匹配，不受 MCP 条目插队影响
	assert.equal(byKey.fiveHour.total, 10000000);
	assert.equal(byKey.weekly.total, 100000);
});

test("智谱老套餐响应（TOKENS_LIMIT + 只有 percentage）：5h 窗按 percentPath 出值，不下发周窗", () => {
	const zhipu = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("open.bigmodel.cn"));
	// 老套餐（level=lite）实测结构：MCP 月额度是 TIME_LIMIT（带 usage/currentValue），
	// token 窗是 TOKENS_LIMIT（只有 percentage，没有额度明细），且没有 unit:6 周窗。
	const res = probe.parseUsageResponseBody(
		{
			code: 200,
			msg: "操作成功",
			success: true,
			data: {
				limits: [
					{ type: "TIME_LIMIT", unit: 5, number: 1, usage: 100, currentValue: 1, remaining: 99, percentage: 1, nextResetTime: 1795574359984 },
					{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 9, nextResetTime: 1793180330831 },
				],
				level: "lite",
			},
		},
		"{}",
		zhipu.parse,
	);
	assert.equal(res.matched, true);
	const byKey = Object.fromEntries(res.credits.windows.map((w) => [w.key, w]));
	// 5h 窗不能因为没有 usage/currentValue 被整条跳过（旧实现就是这么消失的）
	assert.equal(byKey.fiveHour.percent, 9);
	assert.equal(byKey.fiveHour.total, undefined);
	assert.equal(byKey.fiveHour.used, undefined);
	// type=TOKENS_LIMIT 与 CREDIT_LIMIT 同等匹配，不能落到 TIME_LIMIT 条目上
	assert.notEqual(byKey.fiveHour.total, 100);
	// 老套餐不下发 unit:6：周窗不出现，也不被其它条目顶替
	assert.equal(byKey.weekly, undefined);
	assert.equal(byKey.mcpMonthly.total, 100);
	assert.equal(byKey.mcpMonthly.used, 1);
	assert.equal(byKey.mcpMonthly.remaining, 99);
});

test("Kimi booster 独立货币解析：定点余额/分钱换算成元，unlimited 标记", () => {
	const kimi = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.kimi.com"));
	const res = probe.parseUsageResponseBody(
		{
			usage: { limit: "1000", used: "100", resetTime: "2026-02-01T00:00:00Z" },
			boosterWallet: {
				balance: { type: "BOOSTER", amount: "5000000", amountLeft: "1000000" },
				monthlyChargeLimit: { priceInCents: 2000, currency: "CNY" },
				monthlyUsed: { priceInCents: 450, currency: "CNY" },
				monthlyChargeLimitEnabled: true,
			},
		},
		"{}",
		kimi.parse,
	);
	assert.equal(res.matched, true);
	// 主额度不受影响
	assert.equal(res.credits.total, 1000);
	// booster：1,000,000 定点 = 1 分 → amountLeft 1000000 = 1 分 = 0.01 元；amount 5000000 = 0.05 元
	assert.ok(res.booster, "booster 应解析出来");
	assert.equal(res.booster.balance, 0.01);
	assert.equal(res.booster.total, 0.05);
	assert.equal(res.booster.currency, "CNY");
	assert.equal(res.booster.monthlyUsed, 4.5); // 450 分 = 4.5 元
	assert.equal(res.booster.monthlyChargeLimit, 20); // 2000 分 = 20 元
	assert.equal(res.booster.unlimitedMonthly, undefined);
});

test("Kimi booster 月限额未启用（monthlyChargeLimitEnabled=false）时标记 unlimited 且不给数值", () => {
	const kimi = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.kimi.com"));
	const res = probe.parseUsageResponseBody(
		{
			usage: { limit: "1000", used: "100" },
			boosterWallet: {
				balance: { type: "BOOSTER", amount: "5000000", amountLeft: "2000000" },
				monthlyChargeLimitEnabled: false,
			},
		},
		"{}",
		kimi.parse,
	);
	assert.equal(res.booster.unlimitedMonthly, true);
	assert.equal(res.booster.monthlyChargeLimit, undefined);
});

test("Kimi booster 缺 balance 时 booster 不输出（主额度仍正常）", () => {
	const kimi = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.kimi.com"));
	const res = probe.parseUsageResponseBody({ usage: { limit: "100", used: "10" } }, "{}", kimi.parse);
	assert.equal(res.matched, true);
	assert.equal(res.booster, undefined);
});

test("xAI 候选：absoluteUrl 固定官方域、baseUrlContains api.x.ai、带 Grok 客户端头与 preflight", () => {
	const xai = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.x.ai"));
	assert.ok(xai, "候选表应包含 xAI 适配器");
	assert.equal(xai.absoluteUrl, "https://cli-chat-proxy.grok.com/v1/billing?format=credits");
	assert.equal(probe.candidateApplies(xai, "https://api.x.ai", "openai-completions"), true);
	assert.equal(probe.candidateApplies(xai, "https://api.deepseek.com", "openai-completions"), false);
	assert.equal(xai.headers["X-XAI-Token-Auth"], "xai-grok-cli");
	assert.ok(xai.preflight, "xAI 需要 identity 预检");
	assert.equal(xai.preflight.absoluteUrl, "https://cli-chat-proxy.grok.com/v1/user?include=subscription");
	// loadTsCommonJs 经 vm 执行，跨 realm 对象 deepEqual 会误报，故逐字段断言
	assert.equal(xai.preflight.capture.path, "userId");
	assert.equal(xai.preflight.capture.header, "x-userid");
	assert.equal(xai.parse.kind, "custom");
	assert.equal(xai.parse.resolver, "xai-billing");
	// absoluteUrl 生效：usageProbeUrls 只返回该官方 URL，不拼 baseUrl 也不走版本化
	const urls = probe.usageProbeUrls(xai, "https://api.x.ai", ensureVersion);
	assert.equal(urls.length, 1);
	assert.equal(urls[0], "https://cli-chat-proxy.grok.com/v1/billing?format=credits");
});

test("xAI billing 专用解析：percent 优先，否则 cent-wrapper 美元桶，含按需用量", () => {
	const xai = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.x.ai"));
	// percent 形态：creditUsagePercent 直接是占用百分比
	const percentRes = probe.parseUsageResponseBody(
		{
			config: {
				creditUsagePercent: 25,
				currentPeriod: { type: "USAGE_PERIOD_TYPE_MONTHLY", start: "2026-01-01T00:00:00Z", end: "2026-02-01T00:00:00Z" },
				onDemandCap: { val: 10000 },
				onDemandUsed: { val: 1000 },
				prepaidBalance: { val: 5000 },
			},
		},
		"{}",
		xai.parse,
	);
	assert.equal(percentRes.matched, true);
	assert.equal(percentRes.kind, "credits");
	const byKey = Object.fromEntries(percentRes.credits.windows.map((w) => [w.key, w]));
	assert.equal(byKey.included.used, 25);
	assert.equal(byKey.included.total, 100);
	assert.equal(byKey.onDemand.used, 10); // 1000 分 = 10 元
	assert.equal(byKey.onDemand.total, 100); // 10000 分 = 100 元

	// 无 percent 时回退 monthlyLimit/used（cent wrapper → 美元）
	const usdRes = probe.parseUsageResponseBody({ config: { monthlyLimit: { val: 3000 }, used: { val: 750 } } }, "{}", xai.parse);
	assert.equal(usdRes.matched, true);
	const usdByKey = Object.fromEntries(usdRes.credits.windows.map((w) => [w.key, w]));
	assert.equal(usdByKey.included.used, 7.5);
	assert.equal(usdByKey.included.total, 30);

	// 既无 percent 也无美元字段 → 不匹配
	assert.equal(probe.parseUsageResponseBody({ config: {} }, "{}", xai.parse).matched, false);
});

test("Codex 候选：命中 chatgpt.com 的 codex 协议，走 wham/usage 相对路径", () => {
	const codex = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("chatgpt.com"));
	assert.ok(codex, "候选表应包含 OpenAI Codex 适配器");
	assert.equal(codex.path, "/wham/usage");
	assert.equal(probe.candidateApplies(codex, "https://chatgpt.com/backend-api", "openai-codex-responses"), true);
	assert.equal(probe.candidateApplies(codex, "https://chatgpt.com/backend-api", "openai-completions"), false);
	assert.equal(probe.candidateApplies(codex, "https://api.openai.com/v1", "openai-codex-responses"), false);
	// 相对 baseUrl 拼接（pi 的 openai-codex baseUrl 就是 chatgpt.com/backend-api）
	const urls = probe.usageProbeUrls(codex, "https://chatgpt.com/backend-api", ensureVersion);
	assert.ok(urls.some((u) => u === "https://chatgpt.com/backend-api/wham/usage"));
});

test("Codex 专用解析：primary/secondary percent 窗 + credits 余额", () => {
	const codex = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("chatgpt.com"));
	const res = probe.parseUsageResponseBody(
		{
			rate_limit: {
				primary_window: { used_percent: 62, limit_window_seconds: 3600, reset_at: 1706200000 },
				secondary_window: { used_percent: 15, limit_window_seconds: 86400, reset_at: 1706200000 },
			},
			credits: { has_credits: true, balance: 12 },
			rate_limit_reset_credits: { available_count: 2 },
			plan_type: "codex-pro",
		},
		"{}",
		codex.parse,
	);
	assert.equal(res.matched, true);
	assert.equal(res.kind, "credits");
	assert.equal(res.credits.remaining, 12); // credits.balance
	const byKey = Object.fromEntries(res.credits.windows.map((w) => [w.key, w]));
	assert.equal(byKey.primary.used, 62);
	assert.equal(byKey.primary.total, 100);
	assert.equal(byKey.secondary.used, 15);
	assert.equal(byKey.secondary.total, 100);
	// 全空响应不匹配
	assert.equal(probe.parseUsageResponseBody({}, "{}", codex.parse).matched, false);
});

test("preflight 子结构 URL 生成：absoluteUrl 优先、普通 path 走版本化拼接", () => {
	// xAI preflight 有 absoluteUrl → 只返回官方 URL
	const xai = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.x.ai"));
	const preflightUrls = probe.usageProbeUrls({ path: xai.preflight.path, absoluteUrl: xai.preflight.absoluteUrl, rootPath: false }, "https://api.x.ai", ensureVersion);
	assert.equal(preflightUrls.length, 1);
	assert.equal(preflightUrls[0], "https://cli-chat-proxy.grok.com/v1/user?include=subscription");
	// 普通 path（无 absoluteUrl）：版本化 + 原样两条
	const plain = probe.usageProbeUrls({ path: "/v1/user", rootPath: false }, "https://api.x.ai", ensureVersion);
	assert.ok(plain.length >= 1 && plain.length <= 2);
	assert.ok(plain.some((u) => u.includes("/v1/user")));
});

test("credits parse 的 scale 把原始积分换算成主单位（New API quota/500000）", () => {
	const body = { data: { quota: 2_500_000, used_quota: 500_000, success: true } };
	const res = probe.parseUsageResponseBody(body, "{}", {
		kind: "credits",
		remainingPath: "data.quota",
		usedPath: "data.used_quota",
		scale: 500_000,
	});
	assert.equal(res.matched, true);
	assert.equal(res.credits.remaining, 5, "2500000 / 500000 = 5 USD");
	assert.equal(res.credits.used, 1, "500000 / 500000 = 1 USD");
	assert.equal(res.credits.total, undefined);
});

test("credits parse 无 scale 或非法 scale 不缩放（行为不变）", () => {
	const body = { data: { limit: 100, usage: 30 } };
	const res = probe.parseUsageResponseBody(body, "{}", {
		kind: "credits",
		totalPath: "data.limit",
		usedPath: "data.usage",
		scale: 0,
	});
	assert.equal(res.matched, true);
	assert.equal(res.credits.total, 100);
	assert.equal(res.credits.used, 30);
	assert.equal(res.credits.remaining, 70);
});

test("usageProbeUrls noVersionPath 只尝试管理根单 URL（不补 /v1）", () => {
	const cand = { path: "/api/user/self", noVersionPath: true };
	const urls = probe.usageProbeUrls(cand, "https://88api.ai", ensureVersion);
	// vm realm 数组不能 deepStrictEqual，逐项断言
	assert.equal(urls.length, 1);
	assert.equal(urls[0], "https://88api.ai/api/user/self");
});

test("usageProbeUrls noVersionPath 保留子路径前缀", () => {
	const cand = { path: "/api/user/self", noVersionPath: true };
	const urls = probe.usageProbeUrls(cand, "https://host.example/newapi", ensureVersion);
	assert.equal(urls.length, 1);
	assert.equal(urls[0], "https://host.example/newapi/api/user/self");
});

const TR = (k) => `[${k}]`;

test("buildProbeFailureDetail 全量 404 归纳「地址不对」提示并带响应摘要", () => {
	const attempts = [
		{ url: "https://88api.ai/v1/api/user/self", method: "GET", status: 404 },
		{ url: "https://88api.ai/api/user/self", method: "GET", status: 404, body: '{"error":{"message":"Invalid URL"}}' },
	];
	const detail = probe.buildProbeFailureDetail(attempts, TR);
	assert.match(detail, /GET https:\/\/88api\.ai\/api\/user\/self → HTTP 404/);
	assert.match(detail, /Invalid URL/);
	assert.match(detail, /\[mainConfig\.providerUsageHintNotFound\]/);
});

test("buildProbeFailureDetail 全量 401/403 归纳「鉴权」提示", () => {
	const attempts = [{ url: "https://88api.ai/api/user/self", method: "GET", status: 401, body: '{"code":"AUTH_UNAUTHORIZED"}' }];
	const detail = probe.buildProbeFailureDetail(attempts, TR);
	assert.match(detail, /\[mainConfig\.providerUsageHintAuth\]/);
});

test("buildProbeFailureDetail 全部超时/网络错误归纳「超时/网络」提示", () => {
	const attempts = [
		{ url: "https://88api.ai/api/user/self", method: "GET", error: "timeout" },
		{ url: "https://88api.ai/api/user/self", method: "GET", error: "network" },
	];
	const detail = probe.buildProbeFailureDetail(attempts, TR);
	assert.match(detail, /\[mainConfig\.providerUsageAttemptTimeout\]/);
	assert.match(detail, /\[mainConfig\.providerUsageAttemptNetwork\]/);
	assert.match(detail, /\[mainConfig\.providerUsageHintTimeout\]/);
});

test("buildProbeFailureDetail 200 结构不符归纳「接口变更」提示", () => {
	const attempts = [{ url: "https://host/api/user/self", method: "GET", kind: "shape" }];
	const detail = probe.buildProbeFailureDetail(attempts, TR);
	assert.match(detail, /响应结构与预期不符/);
	assert.match(detail, /\[mainConfig\.providerUsageHintShape\]/);
});

test("buildProbeFailureDetail 混合失败归纳「混合」提示，无尝试记录返回空串", () => {
	const detail = probe.buildProbeFailureDetail(
		[
			{ url: "https://a.example/x", method: "GET", status: 404 },
			{ url: "https://a.example/y", method: "GET", status: 401 },
		],
		TR,
	);
	assert.match(detail, /\[mainConfig\.providerUsageHintMixed\]/);
	assert.equal(probe.buildProbeFailureDetail([], TR), "");
});

test("Command Code 候选：host 根 /alpha/billing/credits、专用解析器、模板登记", () => {
	const cc = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.commandcode.ai"));
	assert.ok(cc, "候选表应包含 Command Code 适配器");
	assert.equal(cc.path, "/alpha/billing/credits");
	assert.equal(cc.rootPath, true);
	assert.equal(cc.templateId, "commandcode-credits");
	assert.equal(cc.parse.kind, "custom");
	assert.equal(cc.parse.resolver, "commandcode-credits");
	assert.equal(probe.candidateApplies(cc, "https://api.commandcode.ai/provider/v1", ""), true);
	assert.equal(probe.candidateApplies(cc, "https://api.deepseek.com", ""), false);
	// rootPath 生效：只取 origin 拼接，不拼 /provider/v1 也不走版本化补齐
	const urls = probe.usageProbeUrls(cc, "https://api.commandcode.ai/provider/v1", ensureVersion);
	assert.equal(urls.length, 1);
	assert.equal(urls[0], "https://api.commandcode.ai/alpha/billing/credits");
});

test("Command Code 真实响应：5h/周/月三窗口同时展示，月度按套餐表校验", () => {
	const cc = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.commandcode.ai"));
	// 真实实测响应（GOAT 套餐）：weekly used 6.548505913 恰好等于 70 - 63.451494087
	const live = {
		credits: { belowThreshold: false, creditThreshold: 0, monthlyCredits: 63.451494087, purchasedCredits: 0, freeCredits: 0 },
		windowLimits: {
			limited: true,
			exceeded: null,
			fiveHour: { used: 0.0604245041, cap: 14, exceeded: false, resetAt: 1788503106394 },
			weekly: { used: 6.548505913, cap: 35, exceeded: false, resetAt: 1788939961631 },
		},
	};
	const res = probe.parseUsageResponseBody(live, "{}", cc.parse);
	assert.equal(res.matched, true);
	assert.equal(res.kind, "credits");
	assert.equal(res.credits.remaining, 63.451494087);
	const byKey = Object.fromEntries(res.credits.windows.map((w) => [w.key, w]));
	assert.equal(byKey.fiveHour.used, 0.0604245041);
	assert.equal(byKey.fiveHour.total, 14);
	assert.equal(byKey.weekly.used, 6.548505913);
	assert.equal(byKey.weekly.total, 35);
	// cap 14/35 恰好命中 GOAT（70/月）→ 月度百分比可得
	assert.equal(byKey.monthly.total, 70);
	assert.equal(byKey.monthly.used, 6.548505913);
	assert.equal(byKey.monthly.remaining, 63.451494087);
	assert.equal(res.credits.windows.length, 3);
});

test("Command Code 月度不可信：cap 对不上套餐表时降级只显剩余（不臆造百分比）", () => {
	const cc = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.commandcode.ai"));
	const body = {
		credits: { monthlyCredits: 63.45 },
		windowLimits: {
			fiveHour: { used: 0.06, cap: 999 },
			weekly: { used: 6.54, cap: 35 },
		},
	};
	const res = probe.parseUsageResponseBody(body, "{}", cc.parse);
	assert.equal(res.matched, true);
	const byKey = Object.fromEntries(res.credits.windows.map((w) => [w.key, w]));
	assert.equal(byKey.monthly.total, undefined);
	assert.equal(byKey.monthly.used, undefined);
	assert.equal(byKey.monthly.remaining, 63.45);
	assert.equal(byKey.fiveHour.total, 999); // 5h/周窗口照常展示（wire 值不经套餐表）
});

test("Command Code 形态兼容：snake_case 字段与 credits 内嵌 windowLimits 都能解析", () => {
	const cc = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.commandcode.ai"));
	const body = {
		credits: {
			monthly_credits: "10",
			window_limits: {
				five_hour: { used: 2, cap: 3 },
				weekly: { used: 4, cap: 6 },
			},
		},
	};
	const res = probe.parseUsageResponseBody(body, "{}", cc.parse);
	assert.equal(res.matched, true);
	const byKey = Object.fromEntries(res.credits.windows.map((w) => [w.key, w]));
	assert.equal(byKey.monthly.total, 10); // Go 套餐（3/6 cap 命中）
	assert.equal(byKey.monthly.used, 0);
	assert.equal(byKey.fiveHour.total, 3);
	assert.equal(byKey.weekly.used, 4);
});

test("Command Code 缺 monthlyCredits 时不匹配（关键字段缺失）", () => {
	const cc = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("api.commandcode.ai"));
	assert.equal(probe.parseUsageResponseBody({ windowLimits: { fiveHour: { used: 1, cap: 2 } } }, "{}", cc.parse).matched, false);
});

test("TokenDance 候选：host 根 /portal/api/v1/user/balance、scale 微元、模板登记", () => {
	const td = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("tokendance.space"));
	assert.ok(td, "候选表应包含 TokenDance 适配器");
	assert.equal(td.path, "/portal/api/v1/user/balance");
	assert.equal(td.rootPath, true);
	assert.equal(td.templateId, "tokendance-balance");
	assert.equal(td.parse.kind, "credits");
	assert.equal(td.parse.totalPath, "balance.credits");
	assert.equal(td.parse.usedPath, "balance.credits_used");
	assert.equal(td.parse.remainingPath, "balance.balance");
	assert.equal(td.parse.scale, 1_000_000);
	assert.equal(probe.candidateApplies(td, "https://tokendance.space/gateway/v1", "openai-completions"), true);
	assert.equal(probe.candidateApplies(td, "https://api.deepseek.com", ""), false);
	// rootPath 生效：只取 origin 拼接，不拼 /gateway/v1 也不走版本化补齐
	const urls = probe.usageProbeUrls(td, "https://tokendance.space/gateway/v1", ensureVersion);
	assert.equal(urls.length, 1);
	assert.equal(urls[0], "https://tokendance.space/portal/api/v1/user/balance");
});

test("TokenDance 真实响应：微元换算成元，总/已用/剩三段齐全", () => {
	const td = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("tokendance.space"));
	// 文档示例：credits=58000000 微元=58 元、credits_used=57837189 微元=57.837189 元、balance=162811 微元=0.162811 元
	const live = { balance: { credits: 58000000, credits_used: 57837189, balance: 162811 } };
	const res = probe.parseUsageResponseBody(live, "{}", td.parse);
	assert.equal(res.matched, true);
	assert.equal(res.kind, "credits");
	assert.equal(res.credits.total, 58);
	assert.equal(res.credits.used, 57.837189);
	assert.equal(res.credits.remaining, 0.162811);
});

test("TokenDance 缺 balance 结构时不匹配（字段缺失兜底 raw）", () => {
	const td = probe.USAGE_PROBE_CANDIDATES.find((c) => c.baseUrlContains?.includes("tokendance.space"));
	assert.equal(probe.parseUsageResponseBody({ foo: { bar: 1 } }, "{}", td.parse).matched, false);
	// 三路径全空（结构完全不匹配）才不命中；只要任一命中即合法展示
	assert.equal(probe.parseUsageResponseBody({ balance: {} }, "{}", td.parse).matched, false);
});

test("火山方舟 Agent Plan：全 0 的未订阅响应不匹配（自动落到 Coding Plan 候选）", () => {
	// 未订阅 Agent Plan 时官方返回 200 但四个桶全 0；若当成有效用量就会显示 0/0 假进度条。
	const body = {
		ResponseMetadata: { RequestId: "req-1" },
		Result: {
			AFPFiveHour: { Quota: 0, Used: 0, ResetTime: 1778806800000 },
			AFPWeekly: { Quota: 0, Used: 0, ResetTime: 1778806800000 },
			AFPMonthly: { Quota: 0, Used: 0, ResetTime: 1778806800000 },
			AFPDaily: { Quota: 0, Used: 0 },
		},
	};
	const res = probe.parseUsageResponseBody(body, "{}", { kind: "custom", resolver: "volcengine-plan" });
	assert.equal(res.matched, false);
	assert.equal(res.raw, "{}");
});

test("火山方舟 Agent Plan：AFP 桶换算成百分比，AFPDaily 不上桶", () => {
	const body = {
		Result: {
			// 5h：已用 400 万 token / 1000 万 = 40%；周 200 万/3000 万 = 6.67%；月 1.2 亿/3 亿 = 40%
			AFPFiveHour: { Quota: 10_000_000, Used: 4_000_000, ResetTime: 1778806800000 },
			AFPWeekly: { Quota: 30_000_000, Used: 2_000_000, ResetTime: 1779231600000 },
			AFPMonthly: { Quota: 300_000_000, Used: 120_000_000, ResetTime: 1780482000000 },
			// 控制台不展示的日档：分母小、容易刷出 99% 惊吓值，隐藏。
			AFPDaily: { Quota: 1_000_000, Used: 999_999 },
		},
	};
	const res = probe.parseUsageResponseBody(body, "{}", { kind: "custom", resolver: "volcengine-plan" });
	assert.equal(res.matched, true);
	assert.equal(res.kind, "periods");
	assert.equal(res.periods.rolling.percent, 40);
	// 解析层不做四舍五入（TokenDance 等同样保留原精度），小数位数交给展示层；这里锁精确比值。
	assert.equal(res.periods.weekly.percent, (2_000_000 / 30_000_000) * 100);
	assert.equal(res.periods.monthly.percent, 40);
	assert.equal(res.periods.daily, undefined);
	// 毫秒时间戳 → ISO 字符串
	assert.equal(res.periods.rolling.resetsAt, new Date(1778806800000).toISOString());
});

test("火山方舟 Coding Plan：QuotaUsage[] 的秒级 Percent 直接成档，-1 重置时间省略", () => {
	const body = {
		Result: {
			QuotaUsage: [
				{ Level: "session", Percent: 12, ResetTimestamp: 1782057600 },
				{ Level: "weekly", Percent: 37.5, ResetTimestamp: 1782662400 },
				// -1 = 无活跃窗口/不展示重置行
				{ Level: "monthly", Percent: 68, ResetTimestamp: -1 },
				// 未知窗口名不硬套档位
				{ Level: "quarterly", Percent: 90 },
			],
		},
	};
	const res = probe.parseUsageResponseBody(body, "{}", { kind: "custom", resolver: "volcengine-plan" });
	assert.equal(res.matched, true);
	assert.equal(res.kind, "periods");
	assert.equal(res.periods.rolling.percent, 12);
	assert.equal(res.periods.rolling.resetsAt, new Date(1782057600 * 1000).toISOString());
	assert.equal(res.periods.weekly.percent, 37.5);
	assert.equal(res.periods.monthly.percent, 68);
	assert.equal(res.periods.monthly.resetsAt, undefined);
	assert.equal(res.periods.quarterly, undefined);
});

test("火山方舟：结构完全不匹配（报错体）时不命中，回退 raw 让上层报错", () => {
	const res = probe.parseUsageResponseBody({ ResponseMetadata: { Error: { Code: "InvalidAuthorization" } } }, "ERR_BODY", { kind: "custom", resolver: "volcengine-plan" });
	assert.equal(res.matched, false);
	assert.equal(res.raw, "ERR_BODY");
});

test("火山方舟：Result 包裹缺失时退回根对象（兼容网关直出）", () => {
	const res = probe.parseUsageResponseBody({ AFPFiveHour: { Quota: 100, Used: 50 } }, "{}", { kind: "custom", resolver: "volcengine-plan" });
	assert.equal(res.matched, true);
	assert.equal(res.periods.rolling.percent, 50);
});

test("火山方舟 Agent Plan：只返回日档时不命中（AFPDaily 隐藏，不能当唯一窗口）", () => {
	// 日档分母小、容易刷出 99% 惊吓值，展示层已隐藏；若解析层把它当窗口，就会出现「有进度条但控制台看不到」。
	const body = { Result: { AFPDaily: { Quota: 1_000_000, Used: 999_999 } } };
	const res = probe.parseUsageResponseBody(body, "{}", { kind: "custom", resolver: "volcengine-plan" });
	assert.equal(res.matched, false);
	assert.equal(res.raw, "{}");
});

test("火山方舟 Agent Plan：桶字段走别名兜底，缺档不出桶", () => {
	// 只用 ResetTimestamp 别名 + 只给 5h 档：验证别名解析与「缺档不补 0」。
	const body = { Result: { AFPFiveHour: { Quota: 200, Used: 50, ResetTimestamp: 1782057600 } } };
	const res = probe.parseUsageResponseBody(body, "{}", { kind: "custom", resolver: "volcengine-plan" });
	assert.equal(res.matched, true);
	assert.equal(res.periods.rolling.percent, 25);
	assert.equal(res.periods.rolling.resetsAt, new Date(1782057600 * 1000).toISOString());
	assert.equal(res.periods.weekly, undefined);
	assert.equal(res.periods.monthly, undefined);
});

test("火山方舟 Coding Plan：数组字段别名 Usages/Details 与窗口名别名均可解析", () => {
	// Usages 是 QuotaUsage 的兼容别名；窗口名用 "5h"/"week" 这类别名时必须仍能落到正确档位。
	const res = probe.parseUsageResponseBody(
		{
			Result: {
				Usages: [
					{ Type: "5h", UsedPercent: 22, ResetTimestamp: 1782057600 },
					{ Label: "week", UsedPercent: 61 },
				],
			},
		},
		"{}",
		{ kind: "custom", resolver: "volcengine-plan" },
	);
	assert.equal(res.matched, true);
	assert.equal(res.kind, "periods");
	assert.equal(res.periods.rolling.percent, 22);
	assert.equal(res.periods.rolling.resetsAt, new Date(1782057600 * 1000).toISOString());
	assert.equal(res.periods.weekly.percent, 61);
	assert.equal(res.periods.monthly, undefined);
});
