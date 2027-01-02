import { computed, signal, Text, View } from "nsh";
import { Popover } from "nsh/base";
import { ArrowLeft, Check, Settings } from "nsh-icon-lucide";
import type { AppSettings } from "./api";
import { tr } from './i18n';
import { Icon } from "./icon";
import { formatCostUsd, formatDurationMs, formatPercent, formatRate, formatTokens, sessionCacheRate } from "./sessionMetrics";
import { CONTROL, EASE_OUT, FONT_SANS, GAP, LAYOUT, RADIUS, SPACE, TABULAR_NUMS, TYPE, type Palette } from "./theme";
import { IconButton, tip } from "./widgets";
import type { Workbench } from "./workbench";

type Metric = NonNullable<AppSettings["composerMetric"]>;
const labels: Record<Metric, string> = {
  context: "上下文占用率", used: "上下文用量", total: "累计 Token", cache: "缓存命中率",
  speed: "生成速度", ttft: "首字延迟", cost: "预估费用", ring: "仅显示圆环",
};
const metrics = Object.keys(labels) as Metric[];

function ring(percent: number | null) {
  const arc = Math.round(percent ?? 0) * Math.PI * 20 / 100;
  return `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='3'><circle cx='12' cy='12' r='10' opacity='0.3'/><circle cx='12' cy='12' r='10' transform='rotate(-90 12 12)' stroke-dasharray='${arc} 64'/></svg>`;
}

export function ComposerUsage(props: { wb: Workbench; p: Palette; compact: boolean; disabled?: boolean }) {
  const { wb, p } = props;
  const open = signal(false);
  const picking = signal(false);
  const saving = signal(false);
  const m = wb.sessionMetrics;
  const cacheRate = computed(() => sessionCacheRate(m()));
  const selected = () => wb.settings()?.settings.composerMetric ?? "context";
  const values = computed<Record<Metric, string>>(() => ({
    context: formatPercent(m().contextPercent), used: formatTokens(m().contextTokens), total: formatTokens(m().totalTokens),
    cache: formatPercent(m().cacheHitPercent, 1), speed: formatRate(m().tps), ttft: formatDurationMs(m().ttftMs),
    cost: formatCostUsd(m().costUsd), ring: "",
  }));
  const primary = () => {
    const id = selected();
    const value = values()[id];
    return id === "cache" ? tr("缓存 %{value}", { value }) : id === "ttft" ? tr("首字 %{value}", { value }) : value;
  };
  const usageTip = () => {
    const id = selected();
    const context = values().context;
    return id === "context" || id === "ring"
      ? tr("上下文 %{context} · 点击查看用量", { context })
      : tr("上下文 %{context} · %{metric} %{value} · 点击查看用量", { context, metric: tr(labels[id]), value: values()[id] });
  };
  const tone = () => m().tone === "danger" ? p.danger : m().tone === "warn" ? p.warning : p.graphite;
  const canCompact = () => !props.disabled && wb.view() === "session" && !wb.usesAcp() && !wb.chat.streaming() &&
    !wb.chat.sending() && !wb.chat.stopping() && !wb.chat.compacting() && !wb.chat.permission() && !!m().contextTokens;
  async function choose(id: Metric) {
    if (saving()) return;
    saving.set(true);
    try {
      await wb.api.settingsUpdate({ composerMetric: id });
      const current = wb.settings();
      if (current) wb.settings.set({ ...current, settings: { ...current.settings, composerMetric: id } });
      picking.set(false);
    } catch {
      wb.showToast(tr("未能保存常驻指标，请重试"), "danger");
    } finally {
      saving.set(false);
    }
  }
  const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
  const label = { fontFamily: FONT_SANS, color: p.slate, fontSize: TYPE.caption } as const;
  const value = { ...label, fontVariant: TABULAR_NUMS, color: p.ink, fontWeight: 500 } as const;
  const action = { ...row, height: CONTROL.sm, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control, ...EASE_OUT } as const;
  const detail = (name: string, read: () => string, hint?: string) => (
    <View style={row} tooltip={hint ? tip(p, tr(hint)) : undefined}>
      <Text style={{ ...label, flex: 1 }}>{tr(name)}</Text><Text style={value}>{read()}</Text>
    </View>
  );
  return (
    <Popover open={open()} placement="top" align="end" offset={SPACE.sm} margin={SPACE.md} closeOnEscape closeOnPressOutside
      onOpenChange={({ open: next }) => { open.set(next); picking.set(false); }}
      popupStyle={{ width: LAYOUT.actionMin, backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairlineStrong,
        borderRadius: RADIUS.panel, borderCurve: "continuous", boxShadow: p.shadowPopover }}
      trigger={
        <View testID="composer-usage" role="button" accessible focusable accessibilityLabel={tr("查看会话用量")}
          tooltip={tip(p, usageTip())}
          style={{ ...action, gap: GAP.tight, flexShrink: 0, backgroundColor: open() ? p.ash : "transparent" }}
          hoverStyle={{ backgroundColor: p.ashHover }} activeStyle={{ backgroundColor: p.ashActive }}>
          <Icon icon={ring(m().contextPercent)} size={TYPE.body} style={{ color: tone() }} />
          <If when={!props.compact && selected() !== "ring"}>
            <Text testID="composer-primary" style={{ ...value, fontSize: TYPE.micro, color: p.slate }}>{primary()}</Text>
          </If>
        </View>
      }>
      <If when={open()}>
        {() => (
          <View style={{ padding: SPACE.md, gap: GAP.related }}>
            <View style={row}>
              <Text style={{ ...value, flex: 1, fontSize: TYPE.control, fontWeight: 600 }}>{tr(picking() ? "常驻显示" : "会话用量")}</Text>
              <IconButton p={p} icon={picking() ? ArrowLeft : Settings} accessibilityLabel={tr(picking() ? "返回用量" : "设置常驻指标")}
                onPress={() => picking.set(!picking())} />
            </View>
            <If when={picking()} else={
              <View style={{ gap: GAP.related }}>
                {detail("上下文", () => `${values().used} / ${formatTokens(m().contextWindow)}   ${values().context}`)}
                <View style={{ height: SPACE.xs, borderRadius: RADIUS.pill, backgroundColor: p.ash }}>
                  <View style={{ height: SPACE.xs, borderRadius: RADIUS.pill, backgroundColor: tone(), width: `${m().contextPercent ?? 0}%` }} />
                </View>
                {detail(labels.total, () => values().total)}
                {detail("输入 / 输出", () => `${formatTokens(m().inputTokens)} / ${formatTokens(m().outputTokens)}`)}
                {detail("缓存读 / 写", () => `${formatTokens(m().cacheRead)} / ${formatTokens(m().cacheWrite)}`)}
                <View style={row} tooltip={tip(p, tr(cacheRate().hint))}>
                  <Text style={{ ...label, flex: 1 }}>{tr(cacheRate().label)}</Text>
                  <Text style={value}>{formatPercent(cacheRate().percent, 1)}</Text>
                </View>
                {detail(labels.cost, () => values().cost)}
                <View style={{ height: 1, backgroundColor: p.hairline }} />
                <Text style={{ ...value, fontWeight: 600 }}>{tr(wb.usesAcp() ? "最近一次成功回合" : "最近一次成功调用")}</Text>
                {detail(labels.cache, () => values().cache, "缓存读取占本次输入总量的比例")}
                {detail(labels.speed, () => values().speed, wb.usesAcp() ? "回合输出 Token ÷ 首个片段到回合结束的时间，可能包含工具耗时" : "模型报告的输出 Token ÷ 首末流式片段间隔；单包返回不估算")}
                {detail(labels.ttft, () => values().ttft, wb.usesAcp() ? "从回合开始到首个文本或思考片段" : "从本次模型轮次开始到首个非空输出片段，含思考或工具参数")}
                {detail("调用耗时", () => formatDurationMs(m().totalMs))}
                <If when={wb.usesAcp() && (m().cacheHitPercent === null || m().outputTokens === null || m().costUsd === null)}>
                  <Text style={{ ...label, fontSize: TYPE.micro }}>{tr("「—」表示 ACP 未提供足够数据")}</Text>
                </If>
                <View style={{ ...row, justifyContent: "space-between", borderTopWidth: 1, borderColor: p.hairline, paddingTop: SPACE.sm }}>
                  <View role="button" focusable accessible accessibilityLabel={tr("压缩上下文")} disabled={!canCompact()}
                    style={{ ...action, opacity: canCompact() ? 1 : 0.5 }} hoverStyle={{ backgroundColor: p.ashHover }}
                    onPress={() => { if (canCompact()) { open.set(false); void wb.compactContext(); } }}>
                    <Text style={value}>{tr(wb.chat.compacting() ? "压缩中…" : "压缩上下文")}</Text>
                  </View>
                  <View role="button" focusable accessible accessibilityLabel={tr("查看上下文详情")} style={action} hoverStyle={{ backgroundColor: p.ashHover }}
                    onPress={() => { open.set(false); wb.drawerOpen.set(true); wb.setDrawerTab("context"); }}>
                    <Text style={value}>{tr("查看详情")}</Text>
                  </View>
                </View>
              </View>
            }>
              {() => <View>
                <Each of={metrics} key={id => id}>
                  {(id) => <View role="button" accessible focusable accessibilityLabel={tr("常驻：%{metric}", { metric: tr(labels[id()]) })}
                    style={{ ...action, height: CONTROL.md, backgroundColor: selected() === id() ? p.ash : "transparent" }}
                    hoverStyle={{ backgroundColor: p.ashHover }} onPress={() => void choose(id())}>
                    <Text style={{ ...label, flex: 1 }}>{tr(labels[id()])}</Text><Text style={value}>{values()[id()]}</Text>
                    <Icon icon={Check} size={TYPE.body} style={{ color: p.ink, opacity: selected() === id() ? 1 : 0 }} />
                  </View>}
                </Each>
              </View>}
            </If>
          </View>
        )}
      </If>
    </Popover>
  );
}
