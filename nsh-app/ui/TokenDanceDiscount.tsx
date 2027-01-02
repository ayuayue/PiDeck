import { cleanup, effect, signal, Text } from "nsh";
import type { CommerceApi } from "./api";
import { tr } from "./i18n";
import { TYPE, type Palette } from "./theme";

type Discounts = Record<string, number>;
type PriceSource = Pick<CommerceApi, "discounts">;
type Quote = { prices: Discounts; issue?: "unsupported" | "unavailable" };
const cache = new WeakMap<PriceSource, { until: number; request: Promise<Quote> }>();

// 共享公开报价请求。旧基座不支持报价路由，不能将它或网络错误解释成原价。
export function loadDiscounts(api: PriceSource): Promise<Quote> {
  const cached = cache.get(api);
  if (cached && Date.now() < cached.until) return cached.request;
  const entry = { until: Infinity, request: api.discounts().then<Quote, Quote>(
    (prices) => { entry.until = Date.now() + 6 * 60 * 60 * 1000; return { prices }; },
    (error) => {
      entry.until = Date.now() + 60_000;
      return { prices: {}, issue: String(error).includes("未知的供应商或支付操作") ? "unsupported" : "unavailable" };
    },
  ) };
  cache.set(api, entry);
  return entry.request;
}

export function tokenDanceDiscounts(api: CommerceApi | undefined, visible: () => boolean) {
  const quote = signal<Quote>({ prices: {} });
  let disposed = false;
  cleanup(() => { disposed = true; });
  effect(() => {
    if (api && visible()) void loadDiscounts(api).then((data) => { if (!disposed) quote.set(data); });
  });
  return quote;
}

export function DiscountStatus(props: { p: Palette; issue: () => Quote["issue"] }) {
  return (
    <If when={!!props.issue()}>
      <Text style={{ color: props.p.graphite, fontSize: TYPE.micro, flexShrink: 1, numberOfLines: 1 }}>
        {props.issue() === "unsupported" ? tr("请更新桌面端以查看折扣") : tr("报价暂不可用")}
      </Text>
    </If>
  );
}

export function DiscountLabel(props: { p: Palette; percent: () => number | undefined }) {
  const valid = () => {
    const value = props.percent();
    return typeof value === "number" && value > 0 && value < 100;
  };
  return (
    <If when={valid()}>
      <Text style={{ color: props.p.success, fontSize: TYPE.micro, fontWeight: 600, flexShrink: 0, numberOfLines: 1 }}>
        {tr("省 %{percent}%", { percent: props.percent() ?? 0 })}
      </Text>
    </If>
  );
}
