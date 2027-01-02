import { cleanup, effect, signal, Text } from "nsh";
import type { CommerceApi } from "./api";
import { tr } from "./i18n";
import { TYPE, type Palette } from "./theme";

type Discounts = Record<string, number>;
const cache = new WeakMap<CommerceApi, { until: number; request: Promise<Discounts> }>();

// 两个列表共用一次公开报价请求；失败后短暂退避，不阻塞模型加载。
export function loadDiscounts(api: CommerceApi): Promise<Discounts> {
  const cached = cache.get(api);
  if (cached && Date.now() < cached.until) return cached.request;
  const entry = { until: Infinity, request: api.discounts().then(
    (data) => { entry.until = Date.now() + 6 * 60 * 60 * 1000; return data; },
    () => { entry.until = Date.now() + 60_000; return {}; },
  ) };
  cache.set(api, entry);
  return entry.request;
}

export function tokenDanceDiscounts(api: CommerceApi | undefined, visible: () => boolean) {
  const prices = signal<Discounts>({});
  let disposed = false;
  cleanup(() => { disposed = true; });
  effect(() => {
    if (api && visible()) void loadDiscounts(api).then((data) => { if (!disposed) prices.set(data); });
  });
  return prices;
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
