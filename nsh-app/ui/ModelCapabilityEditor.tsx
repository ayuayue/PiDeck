import { tr } from './i18n';
import { computed, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { multilineInputStyle } from "./SettingsControls";
import type { ModelConfigItem, ModelCostConfig, ModelInfo, ModelRates } from "./api";
import { capacityReferences, completeModel } from "./modelPresets";
import { editLevel, PI_LEVELS, supportedLevels } from "./modelThinking";
import { CONTROL, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";

const copy = {
  complete: "补全缺失能力", noMatch: "没有可补全的字段", reference: "参考同系列容量", referenceHint: "仅填空白项，实际限制以当前接口为准。",
  levels: "思考档位", levelHint: "点击档位启用或隐藏，下方填写接口值。留空使用 Pi 默认映射。",
  defaults: "模型默认", inherit: "跟随全局", reset: "恢复 Pi 默认", hidden: "隐藏", auto: "默认",
  cost: "单价（美元 / 百万 tokens）", clear: "清除价格", add: "添加阶梯", remove: "移除", threshold: "输入超过",
  tierHint: "输入含缓存读写。超过多个阈值时，整次请求按最高命中档计费。",
  options: "高级参数 · JSON", jsonHint: "填写 JSON 对象，留空移除。缓存有效期单位为秒。",
  rates: { input: "输入", output: "输出", cacheRead: "缓存读", cacheWrite: "缓存写", imageOutput: "图片输出" },
  fields: { promptCache: "缓存有效期", inputLimits: "请求与图片限制", samplingParams: "采样参数", samplingParamsByThinkingLevel: "分档采样", compat: "协议兼容性" },
};

type Option = keyof typeof copy.fields;
const options = Object.keys(copy.fields) as Option[];
export type ModelDraft = ModelConfigItem & { optionText?: Partial<Record<Option, string>> };

export function serializeModel({ optionText, ...model }: ModelDraft): ModelConfigItem {
  for (const key of options) {
    const text = optionText?.[key]?.trim();
    if (text === undefined) continue;
    if (!text) { model[key] = null; continue; }
    try {
      const value = JSON.parse(text);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      model[key] = value;
    } catch {
      throw new Error(tr("%{model} · %{field} 必须是 JSON 对象", { model: model.id, field: tr(copy.fields[key]) }));
    }
  }
  const seen = new Set<number>();
  for (const tier of model.cost?.tiers ?? []) {
    const n = tier.inputTokensAbove;
    if (!Number.isSafeInteger(n) || n <= 0 || seen.has(n)) throw new Error(tr("%{model} · 阶梯阈值必须是互不重复的正整数", { model: model.id }));
    seen.add(n);
  }
  for (const rates of [model.cost, ...(model.cost?.tiers ?? [])]) {
    if (rates && Object.values(rates).some((n) => typeof n === "number" && (!Number.isFinite(n) || n < 0))) {
      throw new Error(tr("%{model} · 单价必须是非负数", { model: model.id }));
    }
  }
  return model;
}

const zero: ModelRates = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const rates = Object.keys(zero) as (keyof ModelRates)[];

export function ModelCapabilityEditor(props: {
  p: Palette;
  model: () => ModelDraft;
  provider: () => string;
  references: () => ModelInfo[];
  update: (change: (model: ModelDraft) => ModelDraft) => void;
}) {
  const { p, model: m, update } = props;
  const advanced = signal(false);
  const referencesOpen = signal(false);
  const levels = computed(() => supportedLevels(m()));
  const mappingDraft = signal<{ level: string; text: string } | null>(null);
  const completionMessage = signal("");
  const references = computed(() => capacityReferences(m().id, props.references()).filter((ref) =>
    (!m().contextWindow && ref.contextWindow) || (!m().maxTokens && ref.maxTokens)));
  function complete() {
    const current = m();
    const next = completeModel(current, props.provider(), props.references());
    const changed = next.reasoning !== current.reasoning || next.input !== current.input ||
      next.thinkingLevelMap !== current.thinkingLevelMap || next.contextWindow != current.contextWindow ||
      next.maxTokens != current.maxTokens || next.cost != current.cost;
    completionMessage.set(changed ? "" : copy.noMatch);
    if (changed) update(() => next);
  }
  const tiers = () => m().cost?.tiers ?? [];
  const caption = { color: p.graphite, fontSize: TYPE.micro, lineHeight: 16, fontFamily: FONT_SANS };
  const title = { ...caption, color: p.inkStrong, fontSize: TYPE.caption, fontWeight: 600 } as const;
  const input = {
    backgroundColor: p.canvas, color: p.charcoal, placeholderColor: p.graphite, caretColor: p.ink,
    fontFamily: FONT_MONO, fontSize: TYPE.caption, height: CONTROL.sm, paddingHorizontal: SPACE.xs,
    borderRadius: RADIUS.xs, borderWidth: 1, borderColor: p.hairlineStrong, minWidth: 0,
  };
  const jsonInput = { ...multilineInputStyle(p, 4), fontFamily: FONT_MONO, minWidth: 0 };
  function chip(label: string, press: () => void, active = () => false, name = () => tr(label)) {
    return (
      <View role="button" accessible focusable accessibilityLabel={name()} onPress={press}
        style={{ height: CONTROL.sm, justifyContent: "center", alignItems: "center", paddingHorizontal: SPACE.sm,
          borderRadius: RADIUS.control, backgroundColor: active() ? p.accentSoft : p.paper,
          borderWidth: 1, borderColor: active() ? p.accentBorder : p.hairline }} hoverStyle={{ backgroundColor: p.ashHover }}>
        <Text style={{ ...caption, color: active() ? p.inkStrong : p.graphite, fontWeight: active() ? 600 : 450 }}>{tr(label)}</Text>
      </View>
    );
  }
  function changeCost(change: (cost: ModelCostConfig) => ModelCostConfig) {
    update((prev) => ({ ...prev, cost: change(prev.cost ?? zero) }));
  }
  function price(field: keyof typeof copy.rates, index?: () => number) {
    const value = () => index ? tiers()[index()]?.[field as keyof ModelRates] : m().cost?.[field];
    const label = () => tr(copy.rates[field]);
    const editing = signal<string | null>(null);
    return (
      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
        <Text style={caption}>{label()}</Text>
        <Input accessibilityLabel={index ? tr("阶梯 %{index} %{label}", { index: index() + 1, label: label() }) : tr("费率 %{label}", { label: label() })}
          value={editing() ?? String(value() ?? "")} placeholder={field === "imageOutput" ? tr(copy.rates.output) : "0"} style={input}
          onBlur={() => editing.set(null)}
          onChange={({ value }) => {
            editing.set(value);
            const n = Number(value.trim());
            changeCost((cost) => {
              if (index) return { ...cost, tiers: cost.tiers?.map((t, i) => i === index() ? { ...t, [field]: n } : t) };
              return { ...cost, [field]: field === "imageOutput" && !value.trim() ? undefined : n };
            });
          }} />
      </View>
    );
  }
  return (
    <View style={{ gap: GAP.block }}>
      <View style={{ gap: GAP.related }}>
        <View style={{ flexDirection: "row", gap: GAP.related }}>
          {chip(copy.complete, complete)}
          <If when={references().length > 0 && (!m().contextWindow || !m().maxTokens)}>
            {chip(copy.reference, () => referencesOpen.set(!referencesOpen()), referencesOpen)}
          </If>
        </View>
        <If when={!!completionMessage()}><Text style={caption}>{tr(completionMessage())}</Text></If>
        <If when={referencesOpen() && references().length > 0}>
          <Text style={caption}>{tr(copy.referenceHint)}</Text>
          <Each of={references()} key={(ref) => `${ref.provider}/${ref.id}`}>
            {(ref) => (
              <View role="button" accessible focusable accessibilityLabel={tr("参考同系列容量 %{model}", { model: `${ref().provider}/${ref().id}` })}
                onPress={() => update((prev) => ({ ...prev, contextWindow: prev.contextWindow ?? ref().contextWindow, maxTokens: prev.maxTokens ?? ref().maxTokens }))}
                style={{ flexDirection: "row", gap: GAP.related, padding: SPACE.xs, borderRadius: RADIUS.xs }} hoverStyle={{ backgroundColor: p.ashHover }}>
                <Text style={{ ...caption, flex: 1, numberOfLines: 1, textOverflow: "ellipsis" }}>{`${ref().provider}/${ref().id}`}</Text>
                <Text style={title}>{`${ref().contextWindow ?? "—"} / ${ref().maxTokens ?? "—"}`}</Text>
              </View>
            )}
          </Each>
        </If>
      </View>
      <If when={!!m().reasoning && m().type === "chat"}>
        <View style={{ gap: GAP.related }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={title}>{tr("思考档位 · %{levels}", { levels: levels().join(" / ") })}</Text>
            {chip(copy.reset, () => update((prev) => ({ ...prev, thinkingLevelMap: null, defaultThinkingLevel: null })))}
          </View>
          <Text style={caption}>{tr(copy.levelHint)}</Text>
          <View style={{ flexDirection: "row", gap: GAP.tight }}>
            {PI_LEVELS.map((level) => {
              const enabled = () => levels().includes(level);
              return (
                <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                  {chip(level, () => update((prev) => editLevel(prev, level, enabled() ? null : level)), enabled, () => tr("思考档位 %{level}", { level }))}
                  <If when={enabled()} else={<View style={{ height: CONTROL.sm, justifyContent: "center", alignItems: "center" }}><Text style={caption}>{tr(copy.hidden)}</Text></View>}>
                    <Input accessibilityLabel={tr("档位映射 %{level}", { level })} placeholder={tr(copy.auto)} style={input}
                      value={mappingDraft()?.level === level ? mappingDraft()!.text : m().thinkingLevelMap?.[level] ?? ""}
                      onBlur={() => mappingDraft.set(null)}
                      onChange={({ value }) => {
                        mappingDraft.set({ level, text: value });
                        const fallback = level === "xhigh" || level === "max" ? level : undefined;
                        update((prev) => editLevel(prev, level, value.trim() || fallback));
                      }} />
                  </If>
                </View>
              );
            })}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.tight, alignItems: "center" }}>
            <Text style={caption}>{tr(copy.defaults)}</Text>
            {chip(copy.inherit, () => update((prev) => ({ ...prev, defaultThinkingLevel: null })), () => !m().defaultThinkingLevel)}
            {PI_LEVELS.map((level) => (
              <If when={levels().includes(level)}>
                {chip(level, () => update((prev) => ({ ...prev, defaultThinkingLevel: level })), () => m().defaultThinkingLevel === level, () => tr("模型默认 %{level}", { level }))}
              </If>
            ))}
          </View>
        </View>
      </If>
      <View style={{ gap: GAP.related }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text style={title}>{tr(copy.cost)}</Text>
          <View style={{ flexDirection: "row", gap: GAP.related }}>
            <If when={!!m().cost}>{chip(copy.clear, () => update((prev) => ({ ...prev, cost: null })))}</If>
            {chip(copy.add, () => changeCost((cost) => {
              const { input, output, cacheRead, cacheWrite } = cost;
              return { ...cost, tiers: [...(cost.tiers ?? []), { inputTokensAbove: 0, input, output, cacheRead, cacheWrite }] };
            }))}
          </View>
        </View>
        <View style={{ flexDirection: "row", gap: GAP.related }}>
          {rates.map((field) => price(field))}
          {price("imageOutput")}
        </View>
        <If when={tiers().length > 0}><Text style={caption}>{tr(copy.tierHint)}</Text></If>
        <Each of={tiers()} key={(_, i) => String(i)}>
          {(tier, i) => (
            <View style={{ flexDirection: "row", gap: GAP.tight, alignItems: "flex-end" }}>
              <View style={{ flex: 1.25, minWidth: 0, gap: GAP.tight }}>
                <Text style={caption}>{tr(copy.threshold)}</Text>
                <Input accessibilityLabel={tr("阶梯 %{index} 阈值", { index: i() + 1 })} value={tier().inputTokensAbove ? String(tier().inputTokensAbove) : ""} placeholder="200000" style={input}
                  onChange={({ value }) => changeCost((cost) => ({ ...cost, tiers: cost.tiers?.map((t, n) => n === i() ? { ...t, inputTokensAbove: Number(value) } : t) }))} />
              </View>
              {rates.map((field) => price(field, i))}
              {chip(copy.remove, () => changeCost((cost) => ({ ...cost, tiers: cost.tiers?.filter((_, n) => n !== i()) })))}
            </View>
          )}
        </Each>
      </View>
      <View style={{ gap: GAP.related }}>
        <View style={{ flexDirection: "row" }}>{chip(copy.options, () => advanced.set(!advanced()), advanced)}</View>
        <If when={advanced()}>
          <Text style={caption}>{tr(copy.jsonHint)}</Text>
          {options.map((key) => (
            <View style={{ gap: GAP.tight }}>
              <Text style={caption}>{`${tr(copy.fields[key])} · ${key}`}</Text>
              <Input multiline accessibilityLabel={tr(copy.fields[key])} style={jsonInput} placeholder="{}"
                value={m().optionText?.[key] ?? (m()[key] ? JSON.stringify(m()[key], null, 2) : "")}
                onChange={({ value }) => update((prev) => ({ ...prev, optionText: { ...prev.optionText, [key]: value } }))} />
            </View>
          ))}
        </If>
      </View>
    </View>
  );
}
