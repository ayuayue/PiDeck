import { displayLanguage, tr } from "./i18n";
import { cleanup, computed, effect, Image, keymap, List, Scroll, signal, Text, View, type ImageAsset, type InputRef, type ListRef } from "nsh";
import { Input, Popover, Slider, Switch } from "nsh/base";
import { Icon } from "./icon";
import { Brain, Check, ChevronDown, ChevronUp, Layers, Power, Search, Settings, Sparkles, Star, X } from "nsh-icon-lucide";
import acpLogo from "../assets/brands/acp.svg";
import anthropicLogo from "../assets/brands/anthropic.svg";
import antigravityLogo from "../assets/brands/antigravity.svg";
import claudeLogo from "../assets/brands/claude.svg";
import clineLogo from "../assets/brands/cline.svg";
import copilotLogo from "../assets/brands/copilot.svg";
import codebuddyLogo from "../assets/brands/codebuddy.svg";
import codexLogo from "../assets/brands/codex.svg";
import deepseekLogo from "../assets/brands/deepseek.svg";
import geminiLogo from "../assets/brands/gemini.svg";
import googleLogo from "../assets/brands/google.svg";
import grokLogo from "../assets/brands/grok.svg";
import kimiLogo from "../assets/brands/kimi.svg";
import minimaxLogo from "../assets/brands/minimax.svg";
import mistralLogo from "../assets/brands/mistral.svg";
import kiloLogo from "../assets/brands/kilo.svg";
import mimoLogo from "../assets/brands/mimo.svg";
import ompLogo from "../assets/brands/omp.svg";
import qoderLogo from "../assets/brands/qoder.svg";
import openaiLogo from "../assets/brands/openai.svg";
import opencodeLogo from "../assets/brands/opencode.svg";
import cursorLogo from "../assets/brands/cursor.svg";
import piLogo from "../assets/brands/pi.svg";
import qwenLogo from "../assets/brands/qwen.svg";
import type { AcpConfigOption, AcpConfigOptionValue, AcpModelRate, ModelInfo } from "./api";
import { DiscountLabel, DiscountStatus, tokenDanceDiscounts } from "./TokenDanceDiscount";
import { clampLevel, PI_LEVELS, supportedLevels } from "./modelThinking";
import type { Palette } from "./theme";
import { BRIGHT_WHITE, CONTROL, GAP, LAYOUT, RADIUS, SPACE, EASE_OUT, FONT_MONO, FONT_SANS, TYPE } from "./theme";
import type { Workbench } from "./workbench";
import { Spinner, tip } from "./widgets";

export const StarFilled: string = Star.replace("fill='none'", "fill='currentColor'");

export const THINKING_LEVELS: { level: string; label: string; hint: string }[] = [
  { level: "off", label: "关闭", hint: "不做显式推理" },
  { level: "minimal", label: "极低", hint: "最少推理" },
  { level: "low", label: "低", hint: "轻量推理" },
  { level: "medium", label: "中", hint: "平衡速度与质量" },
  { level: "high", label: "高", hint: "更充分的推理" },
  { level: "xhigh", label: "极高", hint: "深入推理，较慢" },
  { level: "max", label: "最大", hint: "最大推理预算" },
];

export function modelFavoriteKey(provider: string, modelId: string): string {
  return `${provider}/${modelId}`;
}

export function shortModelName(name: string): string {
  if (!name) return tr("默认模型");
  const tail = name.split("/").filter(Boolean).pop() ?? name;
  return tail.length > 26 ? `${tail.slice(0, 25)}…` : tail;
}

export interface ProviderMark {
  /** 品牌 SVG。没有时用 letter 色块。 */
  logo?: ImageAsset;
  letter: string;
  color: string;
  onColor: string;
  acp?: boolean;
}

const PROVIDER_LOGOS: Record<string, ImageAsset> = {
  openai: openaiLogo,
  anthropic: anthropicLogo,
  claude: anthropicLogo,
  "claude-code": anthropicLogo,
  google: googleLogo,
  gemini: googleLogo,
  grok: grokLogo,
  xai: grokLogo,
  "gemini-cli": googleLogo,
  deepseek: deepseekLogo,
  dsh: deepseekLogo,
  codebuddy: codebuddyLogo,
  codex: codexLogo,
  "openai-codex": codexLogo,
  "google-gemini-cli": googleLogo,
  qwen: qwenLogo,
  alibaba: qwenLogo,
  dashscope: qwenLogo,
  opencode: opencodeLogo,
  cursor: cursorLogo,
  "cursor-agent": cursorLogo,
  kimi: kimiLogo,
  moonshot: kimiLogo,
  minimax: minimaxLogo,
  mistral: mistralLogo,
  pi: piLogo,
  acp: acpLogo,
  omp: ompLogo,
  "oh-my-pi": ompLogo,
  antigravity: antigravityLogo,
  agy: antigravityLogo,
  "claude-agent": claudeLogo,
  cline: clineLogo,
  copilot: copilotLogo,
  "github-copilot": copilotLogo,
  kilo: kiloLogo,
  mimo: mimoLogo,
  qoder: qoderLogo,
  "qoder-cn": qoderLogo,
};

const ACP_PROVIDER_IDS = new Set([
  "acp", "claude", "claude-code", "codebuddy", "codex", "gemini-cli", "cursor", "opencode", "qoder", "agy", "dsh", "omp",
  "antigravity", "cline", "copilot", "kilo", "mimo", "qoder-cn", "oh-my-pi",
]);

// 中转站的路由可以有多层前缀，优先识别最靠近末尾的模型族。
function modelLogo(value: string): ImageAsset | undefined {
  const tokens = value.toLowerCase().match(/[a-z]+[0-9]*/g) ?? [];
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i];
    if (/^(gpt[0-9]*|chatgpt|o[134])$/.test(token)) return openaiLogo;
    if (token === "ds") return deepseekLogo;
    const family = token.replace(/[0-9]+$/, "");
    if (/^(claude|gemini|grok|deepseek|qwen|kimi|minimax|mistral|codex)$/.test(family)) {
      return PROVIDER_LOGOS[family];
    }
  }
  return undefined;
}

const LETTER_MARK_COLORS = [BRIGHT_WHITE.info, BRIGHT_WHITE.success, BRIGHT_WHITE.brandHover, BRIGHT_WHITE.warning];

export function providerMark(provider: string, modelId = "", name = ""): ProviderMark {
  const key = provider.trim().toLowerCase();
  const brand = Object.hasOwn(PROVIDER_LOGOS, key) ? PROVIDER_LOGOS[key] : undefined;
  // 后端选择器传入的是工具本身，不按模型族把 Claude Agent / Gemini CLI 替换成厂商标志。
  const logo = modelId === provider && brand ? (key === "gemini" ? geminiLogo : brand) : modelLogo(modelId) ?? modelLogo(name) ?? brand;
  const acp = ACP_PROVIDER_IDS.has(key) || key.startsWith("acp") || key.endsWith("-agent");
  const letter = (key.replace(/[^a-z0-9]/g, "").slice(0, 2) || "?").toUpperCase();
  return {
    logo,
    letter: logo ? "" : letter,
    color: LETTER_MARK_COLORS[(letter.charCodeAt(0) + (letter.charCodeAt(1) || 0)) % LETTER_MARK_COLORS.length],
    onColor: BRIGHT_WHITE.paper,
    acp,
  };
}

const THINKING_LABEL_BY_LEVEL = new Map(THINKING_LEVELS.map((item) => [item.level, item.label]));

export function findAcpModelOption(options: readonly AcpConfigOption[]): AcpConfigOption | null {
  return (
    options.find((opt) => opt.category === "model") ??
    options.find((opt) => opt.id.toLowerCase() === "model") ??
    null
  );
}

export function findAcpThoughtOption(options: readonly AcpConfigOption[]): AcpConfigOption | null {
  const isThought = (opt: AcpConfigOption) =>
    opt.type === "select" &&
    Array.isArray(opt.options) &&
    opt.options.length > 0 &&
    (opt.category === "thought_level" ||
      ["thought_level", "reasoning_effort", "thinking", "thinking_level"].includes(opt.id.toLowerCase()));
  return (
    options.find((opt) => opt.category === "thought_level" && isThought(opt)) ??
    options.find(isThought) ??
    null
  );
}

export function extraAcpConfigOptions(options: readonly AcpConfigOption[]): AcpConfigOption[] {
  const modelOpt = findAcpModelOption(options);
  const thoughtOpt = findAcpThoughtOption(options);
  const extras = options.filter((opt) => opt !== modelOpt && opt !== thoughtOpt);
  return extras.sort((a, b) => {
    const aMode = a.category === "mode" || a.id.toLowerCase() === "mode" ? 0 : 1;
    const bMode = b.category === "mode" || b.id.toLowerCase() === "mode" ? 0 : 1;
    return aMode - bMode;
  });
}

export function formatAcpConfigOptionValue(option: AcpConfigOption): string {
  if (option.type === "boolean" || typeof option.currentValue === "boolean") {
    return tr(option.currentValue ? "开启" : "关闭");
  }
  const current = String(option.currentValue ?? "");
  const matched = option.options?.find((item) => item.value === current);
  return matched?.name || current || tr("默认");
}

export function shortAcpOptionLabel(name: string, max = 16): string {
  const clean = name.trim();
  if (!clean) return tr("默认");
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function thinkingLabel(label: string): string {
  return label === "关闭" && displayLanguage() === "en" ? "Off" : tr(label);
}

function acpThinkingLabel(item: AcpConfigOptionValue): string {
  const key = item.value.trim().toLowerCase();
  const normalizedName = item.name.trim().toLowerCase();
  const mapped = THINKING_LABEL_BY_LEVEL.get(key);
  if (
    mapped &&
    (!normalizedName ||
      normalizedName === key ||
      /^(off|none|minimal|low|medium|high|xhigh|extra high|max)$/.test(normalizedName))
  ) {
    return thinkingLabel(mapped);
  }
  return item.name || item.value;
}

export function thinkingOptions(wb: Workbench) {
  if (wb.usesAcp()) {
    const thoughtOpt = findAcpThoughtOption(wb.chat.configOptions());
    if (!thoughtOpt?.options?.length) return [];
    return thoughtOpt.options.map((item) => ({
      level: item.value,
      label: item.value ? acpThinkingLabel(item) : tr("默认"),
      hint: item.description || "",
    }));
  }
  const all = wb.thinkingLevels();
  const levels = supportedLevels(wb.chat.model(), all.length ? all : undefined);
  return THINKING_LEVELS.filter((item) => levels.includes(item.level)).map((item) => ({ ...item, label: thinkingLabel(item.label), hint: tr(item.hint) }));
}

export function thinkingSliderIndex(level: string, levels: { level: string }[]): number {
  if (levels.length === 0) return 0;
  const exact = levels.findIndex((item) => item.level === level);
  if (exact >= 0) return exact;
  const active = clampLevel(PI_LEVELS.includes(level) ? level : "medium", levels.map((item) => item.level));
  return Math.max(0, levels.findIndex((item) => item.level === active));
}

interface ModelSection {
  id: string;
  title: string;
  isFavorites: boolean;
  items: ModelInfo[];
}

export function formatModelRate(rate?: AcpModelRate | null): string | null {
  if (!rate) return null;
  if (rate.free) return tr("免费");
  if (typeof rate.rate !== "number" || !Number.isFinite(rate.rate)) return null;
  return `${rate.rate}×`;
}

function modelRateSearchText(rate?: AcpModelRate | null): string {
  const label = formatModelRate(rate);
  if (!label) return "";
  const parts = [label, "折扣"];
  if (!rate?.free) parts.push(`${rate?.rate}x`);
  if (rate?.was !== undefined) parts.push(`${rate.was}×`, `${rate.was}x`);
  return parts.join(" ");
}

export function providerLabel(model: ModelInfo): string {
  return [model.providerName || model.provider, model.groupName].filter(Boolean).join(" · ");
}

export function modelDetails(model: ModelInfo): string {
  return [model.name, model.id !== model.name ? model.id : "", providerLabel(model)].filter(Boolean).join("\n");
}

function matchesModel(model: ModelInfo, needle: string): boolean {
  if (!needle) return true;
  const key = modelFavoriteKey(model.provider, model.id);
  const haystack = [
    model.name || "",
    model.id,
    providerLabel(model),
    model.description || "",
    modelRateSearchText(model.rate),
    key,
    model.reasoning ? "reasoning thinking 推理" : "fast",
  ]
    .join(" ")
    .toLowerCase();
  return needle.split(/\s+/).every((part) => !part || haystack.includes(part));
}

export function buildModelSections(
  models: ModelInfo[],
  favorites: string[],
  query: string,
  favoritesOnly: boolean,
): ModelSection[] {
  const needle = query.trim().toLowerCase();
  const matched = models.filter((model) => !model.groupDisabled && matchesModel(model, needle));
  const favOrder = new Map<string, number>();
  favorites.forEach((key, index) => {
    if (!favOrder.has(key)) favOrder.set(key, index);
  });

  const favItems: ModelInfo[] = [];
  const rest: ModelInfo[] = [];
  for (const model of matched) {
    const key = modelFavoriteKey(model.provider, model.id);
    if (favOrder.has(key)) favItems.push(model);
    else rest.push(model);
  }
  favItems.sort(
    (a, b) =>
      (favOrder.get(modelFavoriteKey(a.provider, a.id)) ?? 0) -
      (favOrder.get(modelFavoriteKey(b.provider, b.id)) ?? 0),
  );

  const sections: ModelSection[] = [];
  if (favItems.length > 0) {
    sections.push({ id: "__favorites__", title: tr("已收藏"), isFavorites: true, items: favItems });
  }
  if (!favoritesOnly) {
    const byProvider = new Map<string, ModelInfo[]>();
    for (const model of rest) {
      const provider = model.provider || tr("其他");
      const list = byProvider.get(provider);
      if (list) list.push(model);
      else byProvider.set(provider, [model]);
    }
    const families = new Map<string, ModelSection[]>();
    for (const [provider, items] of byProvider) {
      const family = items[0].providerName || provider;
      const list = families.get(family) ?? [];
      const section = { id: `provider:${provider}`, title: providerLabel(items[0]) || provider, isFavorites: false, items };
      if (provider === family) list.unshift(section);
      else list.push(section);
      families.set(family, list);
    }
    for (const list of families.values()) sections.push(...list);
  }
  return sections;
}

export function ModelRateBadge(props: { p: Palette; rate: () => AcpModelRate | null | undefined }) {
  const p = props.p;
  const label = () => formatModelRate(props.rate());
  const was = () => {
    const rate = props.rate();
    if (!rate || rate.free || rate.was === undefined || !Number.isFinite(rate.was)) return "";
    return `${rate.was}×`;
  };
  return (
    <If when={!!label()}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}>
        <If when={!!was()}>
          <Text
            style={{
              fontSize: 10,
              lineHeight: 14,
              color: p.mist,
              fontFamily: FONT_SANS,
              fontVariant: ["tabular-nums"],
              textDecorationLine: "line-through",
            }}
          >
            {was()}
          </Text>
        </If>
        <View
          style={{
            height: 16,
            paddingHorizontal: 4,
            borderRadius: 4,
            borderWidth: 1,
            borderColor: p.hairline,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: p.paper,
          }}
        >
          <Text
            style={{
              fontSize: 10,
              lineHeight: 13,
              fontWeight: 600,
              color: props.rate()?.free ? p.success : p.graphite,
              fontFamily: FONT_SANS,
              fontVariant: ["tabular-nums"],
            }}
          >
            {label()}
          </Text>
        </View>
      </View>
    </If>
  );
}

export function ModelPickerPanel(props: {
  wb: Workbench;
  p: Palette;
  onClose: () => void;
  maxListHeight?: number;
  autoFocus?: boolean;
  onSearchRef?: (ref: InputRef | null) => void;
}) {
  const wb = props.wb;
  const p = props.p;
  const query = signal("");
  const favoritesOnly = signal(false);
  // null 表示还没手动移动过：焦点跟随当前已选模型，避免长列表从第一项开始翻。
  const activeIndex = signal<number | null>(null);
  let searchRef: InputRef | null = null;

  const isAcp = () => wb.usesAcp();
  const sections = computed(() =>
    buildModelSections(
      wb.chat.models().map(wb.presentedModel),
      isAcp() ? [] : wb.favoriteModels(),
      query(),
      isAcp() ? false : favoritesOnly(),
    ),
  );
  const flatModels = computed(() => sections().flatMap((section) => section.items));
  const discounts = tokenDanceDiscounts(wb.api.commerce, () => !isAcp() && wb.chat.models().some(m => m.provider === "tokendance"));
  const favoriteSet = computed(() => new Set(wb.favoriteModels()));

  const isCurrent = (model: ModelInfo) => {
    const current = wb.chat.model();
    return current?.provider === model.provider && current.id === model.id;
  };
  const selectedIndex = computed(() => flatModels().findIndex(isCurrent));
  const resolvedActiveIndex = () => {
    const list = flatModels();
    if (list.length === 0) return 0;
    const index = activeIndex();
    if (index === null) return Math.max(0, selectedIndex());
    return Math.min(Math.max(0, index), list.length - 1);
  };

  const pick = (model: ModelInfo) => {
    props.onClose();
    void wb.setModel(model.provider, model.id);
  };

  const moveActive = (delta: number) => {
    const list = flatModels();
    if (list.length === 0) return;
    const next = (resolvedActiveIndex() + delta + list.length) % list.length;
    activeIndex.set(next);
  };

  const pickActive = () => {
    const list = flatModels();
    if (list.length === 0) return;
    const target = list[Math.min(resolvedActiveIndex(), list.length - 1)];
    if (target) pick(target);
  };

  const opts = { when: "always", overFocused: true } as const;
  const offs = [
    keymap.bind("down", () => moveActive(1), { ...opts, repeat: true }),
    keymap.bind("up", () => moveActive(-1), { ...opts, repeat: true }),
    keymap.bind("enter", pickActive, opts),
    keymap.bind(
      "escape",
      () => {
        if (query()) {
          query.set("");
          activeIndex.set(0);
        } else {
          props.onClose();
        }
      },
      opts,
    ),
  ];
  cleanup(() => {
    for (const off of offs) off?.();
  });

  return (
      <View style={{ width: "100%" }}>
        {/* 顶部搜索与收藏筛选 */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.related,
            paddingHorizontal: SPACE.sm,
            paddingVertical: SPACE.sm,
            borderBottomWidth: 1,
            borderBottomColor: p.hairline,
            backgroundColor: p.paper,
          }}
        >
          <Icon icon={Search} size={TYPE.body} style={{ color: p.graphite, flexShrink: 0 }} />
          <Input
            ref={(ref) => {
              searchRef = ref;
              props.onSearchRef?.(ref);
            }}
            autoFocus={props.autoFocus}
            accessibilityLabel={tr("搜索模型")}
            value={query()}
            placeholder={tr("搜索模型或供应商…")}
            submitBehavior="submit"
            onSubmit={pickActive}
            onChange={({ value }) => {
              query.set(value);
              activeIndex.set(0);
            }}
            style={{
              flex: 1,
              height: CONTROL.md,
              backgroundColor: "transparent",
              color: p.inkStrong,
              fontSize: TYPE.control,
              lineHeight: 20,
              fontFamily: FONT_SANS,
              placeholderColor: p.graphite,
              caretColor: p.brand,
            }}
          />
          <If when={query().length > 0}>
            <View
              role="button"
              accessible
              focusable
              focusVisibleStyle={{ backgroundColor: p.ashHover }}
              accessibilityLabel={tr("清空模型搜索")}
              onPress={() => {
                query.set("");
                activeIndex.set(0);
                searchRef?.focus();
              }}
              style={{
                width: CONTROL.sm,
                height: CONTROL.sm,
                borderRadius: RADIUS.control,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
              hoverStyle={{ backgroundColor: p.ashHover }}
            >
              <Icon icon={X} size={11.5} style={{ color: p.mist }} />
            </View>
          </If>
          <If when={!isAcp()}>
            <View
              role="button"
              accessible
              focusable
              focusVisibleStyle={{ borderColor: p.ink }}
              accessibilityLabel={tr(favoritesOnly() ? "显示全部模型" : "仅看收藏模型")}
              tooltip={tip(p, tr(favoritesOnly() ? "显示全部模型" : "仅看收藏模型"))}
              onPress={() => {
                favoritesOnly.set(!favoritesOnly());
                activeIndex.set(0);
              }}
              style={{
                height: CONTROL.sm,
                paddingHorizontal: SPACE.sm,
                borderRadius: RADIUS.control,
                flexDirection: "row",
                alignItems: "center",
                gap: GAP.tight,
                flexShrink: 0,
                backgroundColor: favoritesOnly() ? p.warningBg : p.ash,
                borderWidth: 1,
                borderColor: favoritesOnly() ? p.warningBorder : "transparent",
                ...EASE_OUT,
              }}
              hoverStyle={{ backgroundColor: favoritesOnly() ? p.warningBg : p.ashHover }}
            >
              <Icon
                icon={favoritesOnly() ? StarFilled : Star}
                size={11.5}
                style={{ color: favoritesOnly() ? p.warning : p.graphite }}
              />
              <Text
                style={{
                  fontSize: 11,
                  lineHeight: 14,
                  fontWeight: 500,
                  color: favoritesOnly() ? p.warning : p.slate,
                  fontFamily: FONT_SANS,
                }}
              >
                {tr('收藏')}
              </Text>
            </View>
          </If>
        </View>

        {/* 模型列表 */}
        <If
          when={flatModels().length > 0}
          else={
            <View style={{ alignItems: "center", justifyContent: "center", gap: GAP.related, paddingVertical: SPACE.gutter, paddingHorizontal: SPACE.lg }}>
              <If when={(isAcp() ? wb.chat.preparing() : wb.catalogSyncing()) && wb.chat.models().length === 0}>
                <Spinner p={p} color={p.brand} size={13} />
              </If>
              <Text style={{ fontSize: 12, lineHeight: 17, color: p.mist, fontFamily: FONT_SANS }}>
                {tr(isAcp()
                  ? wb.chat.models().length === 0
                    ? wb.chat.preparing()
                      ? "正在连接 ACP 并读取模型…"
                      : wb.chat.status() === "idle" || wb.chat.status() === "error"
                        ? "尚未连接 ACP 运行时，点击下方加载预设"
                        : "当前 ACP 工具未提供可切换模型"
                    : "没有匹配的模型"
                  : wb.catalogSyncing() && wb.chat.models().length === 0
                    ? "正在同步模型列表…"
                    : favoritesOnly() && wb.favoriteModels().length === 0
                      ? "暂无收藏模型，点击星标即可收藏"
                      : "没有匹配的模型")}
              </Text>
              <If when={isAcp() && wb.chat.models().length === 0 && (wb.chat.status() === "idle" || wb.chat.status() === "error") && !wb.chat.preparing()}>
                <View
                  role="button"
                  accessible
                  accessibilityLabel={tr("立即加载 ACP 模型与预设")}
                  onPress={() => wb.warmupEngine(true)}
                  style={{
                    height: 28,
                    paddingHorizontal: SPACE.md,
                    borderRadius: RADIUS.control,
                    backgroundColor: p.ash,
                    alignItems: "center",
                    justifyContent: "center",
                    ...EASE_OUT,
                  }}
                  hoverStyle={{ backgroundColor: p.ashHover }}
                  activeStyle={{ backgroundColor: p.ashActive }}
                >
                  <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.inkStrong, fontFamily: FONT_SANS }}>
                    {tr('立即加载 ACP 预设')}
                  </Text>
                </View>
              </If>
            </View>
          }
        >
          {() => (
            <Scroll style={{ maxHeight: props.maxListHeight ?? 300 }}>
              <View style={{ padding: SPACE.xs, gap: GAP.group }}>
                {/* 筛选后同组可能从视口外移到首行，重建该组的虚拟列表，避免沿用旧的可见区。 */}
                <Each of={sections()} key={(section) => JSON.stringify([section.id, section.items[0]?.id, section.items.length])}>
                  {(section) => {
                    let list: ListRef | undefined;
                    // 各组共用外层滚动区，只有命中的组能定位；ACP 的当前模型可能晚于列表到达。
                    const target = computed(() => activeIndex() === null ? section().items.findIndex(isCurrent) : -1);
                    effect(() => {
                      const index = target();
                      if (index >= 0) list?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
                    });
                    return <View style={{ gap: GAP.tight }}>
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: GAP.tight,
                          paddingHorizontal: SPACE.sm,
                          paddingTop: SPACE.xs,
                          paddingBottom: 0,
                        }}
                      >
                        <If when={section().isFavorites} else={
                          <If when={!!providerMark(section().items[0]?.providerName || section().title).logo} else={<Icon icon={Layers} size={14} style={{ color: p.graphite }} />}>
                            <ProviderBadge provider={section().items[0]?.providerName || section().title} size={14} />
                          </If>
                        }>
                          <Icon icon={StarFilled} size={10.5} style={{ color: p.warning, flexShrink: 0 }} />
                        </If>
                        <Text
                          style={{
                            fontSize: 11,
                            lineHeight: 14,
                            fontWeight: 600,
                            letterSpacing: 0.3,
                            color: section().isFavorites ? p.warning : p.graphite,
                            flexShrink: 1,
                            numberOfLines: 1,
                            fontFamily: FONT_SANS,
                          }}
                        >
                          {section().title}
                        </Text>
                        <Text
                          style={{
                            fontSize: 10.5,
                            lineHeight: 14,
                            color: p.graphite,
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {section().items.length}
                        </Text>
                        <If when={!isAcp() && section().id === "provider:tokendance"}>
                          <DiscountStatus p={p} issue={() => discounts().issue} />
                        </If>
                      </View>
                      <List
                        each={section().items}
                        keyExtractor={(model) => modelFavoriteKey(model.provider, model.id)}
                        viewport="parent"
                        estimatedItemSize={44}
                        ref={(ref) => { list = ref; }}
                        contentStyle={{ gap: GAP.tight }}
                      >
                        {(model) => {
                          const key = () => modelFavoriteKey(model().provider, model().id);
                          const isFav = () => favoriteSet().has(key());
                          const isSelected = () => isCurrent(model());
                          const isActive = () => {
                            const list = flatModels();
                            const cur = list[Math.min(resolvedActiveIndex(), Math.max(0, list.length - 1))];
                            return !!cur && cur.provider === model().provider && cur.id === model().id;
                          };
                          const label = () => model().name || model().id;

                          return (
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                minHeight: CONTROL.lg,
                                borderRadius: RADIUS.control,
                                borderCurve: "continuous",
                                backgroundColor: isSelected()
                                  ? p.brandSoft
                                  : isActive()
                                    ? p.ash
                                    : "transparent",
                                ...EASE_OUT,
                              }}
                              hoverStyle={{ backgroundColor: isSelected() ? p.brandSoft : p.ash }}
                            >
                              <View
                                role="button"
                                accessible
                                focusable
                                focusVisibleStyle={{ backgroundColor: p.ashActive }}
                                accessibilityLabel={model().groupName ? label() + " · " + providerLabel(model()) : label()}
                                tooltip={tip(p, modelDetails(model()))}
                                onPress={() => pick(model())}
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  borderRadius: RADIUS.control,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: GAP.related,
                                  paddingLeft: SPACE.sm,
                                  paddingRight: SPACE.xs,
                                  paddingVertical: SPACE.xs,
                                }}
                              >
                                <ProviderBadge provider={model().providerName || model().provider} modelId={model().id} name={label()} />
                                <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                                  <Text
                                    style={{
                                      fontSize: TYPE.control,
                                      lineHeight: 18,
                                      fontWeight: isSelected() ? 600 : 500,
                                      color: isSelected() ? p.inkStrong : p.charcoal,
                                      fontFamily: FONT_SANS,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {label()}
                                  </Text>
                                  <Text
                                    style={{
                                      fontSize: TYPE.micro,
                                      lineHeight: 14,
                                      color: p.graphite,
                                      fontFamily: FONT_SANS,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {`${section().isFavorites ? `${providerLabel(model())} · ` : ""}${model().id}${model().reasoning ? tr(" · 推理") : ""}`}
                                  </Text>
                                  <If when={!!model().description}>
                                    <Text
                                      style={{
                                        fontSize: 11,
                                        lineHeight: 14,
                                        color: p.graphite,
                                        fontFamily: FONT_SANS,
                                        numberOfLines: 1,
                                      }}
                                    >
                                      {model().description}
                                    </Text>
                                  </If>
                                </View>
                                <DiscountLabel p={p} percent={() => !isAcp() && model().provider === "tokendance" ? discounts().prices[model().id] : undefined} />
                                <ModelRateBadge p={p} rate={() => model().rate} />
                                <If when={isSelected()}>
                                  <Icon icon={Check} size={13.5} style={{ color: p.brand, flexShrink: 0 }} />
                                </If>
                              </View>
                              <If when={!isAcp()}>
                                <View
                                  role="button"
                                  accessible
                                  focusable
                                  accessibilityLabel={tr(isFav() ? '取消收藏 %{name}' : '收藏 %{name}', { name: label() })}
                                  tooltip={tip(p, tr(isFav() ? "取消收藏" : "收藏模型"))}
                                  onPress={() => void wb.toggleFavoriteModel(model().provider, model().id)}
                                  style={{
                                    width: CONTROL.lg,
                                    height: CONTROL.lg,
                                    marginRight: SPACE.xs,
                                    borderRadius: RADIUS.control,
                                    alignItems: "center",
                                    justifyContent: "center",
                                    flexShrink: 0,
                                    ...EASE_OUT,
                                  }}
                                  hoverStyle={{ backgroundColor: p.ashHover }}
                                  focusVisibleStyle={{ backgroundColor: p.ashHover }}
                                  activeStyle={{ backgroundColor: p.ashActive }}
                                >
                                  <Icon
                                    icon={isFav() ? StarFilled : Star}
                                    size={13}
                                    style={{ color: isFav() ? p.warning : p.mist }}
                                  />
                                </View>
                              </If>
                            </View>
                          );
                        }}
                      </List>
                    </View>;
                  }}
                </Each>
              </View>
            </Scroll>
          )}
        </If>
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: p.hairline,
            paddingHorizontal: SPACE.sm,
            paddingVertical: SPACE.xs,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <View
            role="button"
            focusable
            accessible
            accessibilityLabel={tr(isAcp() ? "管理 ACP 工具" : "管理模型与供应商")}
            onPress={() => {
              props.onClose();
              wb.openSettings(isAcp() ? "acp" : "models");
            }}
            style={{
              flex: 1,
              height: CONTROL.md,
              paddingHorizontal: SPACE.sm,
              borderRadius: RADIUS.control,
              flexDirection: "row",
              alignItems: "center",
              gap: GAP.tight,
              ...EASE_OUT,
            }}
            focusVisibleStyle={{ backgroundColor: p.ashHover }}
            hoverStyle={{ backgroundColor: p.ashHover }}
            activeStyle={{ backgroundColor: p.ashActive }}
          >
            <Icon icon={Settings} size={12.5} style={{ color: p.graphite }} />
            <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.slate, fontFamily: FONT_SANS }}>
              {tr(isAcp() ? "管理 ACP 工具…" : "模型与供应商设置…")}
            </Text>
          </View>
        </View>
      </View>
  );
}

export function ModelDropdown(props: {
  wb: Workbench;
  p: Palette;
  displayName: () => string;
  fallbackProvider?: () => string;
}) {
  const wb = props.wb;
  const p = props.p;
  const open = signal(false);
  const current = computed(() => {
    const model = wb.chat.model();
    return model ? wb.presentedModel(model) : null;
  });
  let searchRef: InputRef | null = null;

  return (
    <Popover
      open={open()}
      placement="top"
      align="start"
      offset={SPACE.sm}
      margin={SPACE.md}
      closeOnEscape
      closeOnPressOutside
      onOpenChange={({ open: next }) => {
        open.set(next);
        if (next) {
          if (wb.usesAcp()) {
            if ((wb.chat.status() === "idle" || wb.chat.status() === "error") && !wb.chat.preparing()) wb.warmupEngine(true);
          } else if (wb.chat.models().length === 0) {
            void wb.syncModelCatalog({ silent: true });
          }
        }
      }}
      onOpen={() => {
        searchRef?.focus();
      }}
      popupStyle={{
        width: 348,
        backgroundColor: p.paper,
        borderWidth: 1,
        borderColor: p.hairlineStrong,
        borderRadius: RADIUS.panel,
        borderCurve: "continuous",
        boxShadow: p.shadowPopover,
        overflow: "hidden",
      }}
      trigger={
        <View
          role="button"
          accessible
          focusable
          focusVisibleStyle={{ backgroundColor: p.ashActive }}
          accessibilityLabel={tr("切换模型")}
          tooltip={tip(p, current() ? modelDetails(current()!) : props.displayName() || tr("切换模型"), { placement: "top" })}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingHorizontal: SPACE.xs,
            height: CONTROL.sm,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            flexShrink: 1,
            minWidth: 0,
            maxWidth: 220,
            backgroundColor: open() ? p.ashActive : "transparent",
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <ProviderBadge
            provider={current()?.providerName || current()?.provider || props.fallbackProvider?.() || ""}
            modelId={wb.chat.model()?.id ?? props.fallbackProvider?.()}
            name={props.displayName()}
            size={16}
          />
          <Text
            style={{
              fontSize: TYPE.control,
              lineHeight: 16,
              fontWeight: 500,
              color: open() ? p.inkStrong : p.slate,
              fontFamily: FONT_SANS,
              flexShrink: 1,
              numberOfLines: 1,
            }}
          >
            {shortModelName(props.displayName())}
          </Text>
          <If when={!!current()?.groupName || !!current()?.groupDisabled}>
            <Text style={{ fontSize: TYPE.caption, color: p.graphite, numberOfLines: 1, flexShrink: 0, maxWidth: CONTROL.lg * 2 }}>
              {current()?.groupDisabled ? tr("不可用") : "· " + current()?.groupName}
            </Text>
          </If>
          <ModelRateBadge p={p} rate={() => wb.chat.model()?.rate} />
          <Icon
            icon={open() ? ChevronUp : ChevronDown}
            size={11}
            style={{
              color: p.mist,
              flexShrink: 0,
            }}
          />
        </View>
      }
    >
      <If when={open()}>
        {() => (
          <ModelPickerPanel
            wb={wb}
            p={p}
            autoFocus
            onClose={() => open.set(false)}
            onSearchRef={(ref) => {
              searchRef = ref;
            }}
          />
        )}
      </If>
    </Popover>
  );
}

export function ProviderBadge(props: { provider: string; modelId?: string; name?: string; size?: number }) {
  const mark = computed(() => providerMark(props.provider, props.modelId, props.name));
  const size = props.size ?? 18;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.max(4, Math.round(size * 0.28)),
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        overflow: "hidden",
        backgroundColor: mark().logo ? "#f4f4f5" : mark().color,
      }}
    >
      <If when={!!mark().logo} else={
        <Text
          style={{
            fontSize: mark().letter.length > 1 ? Math.max(8, size * 0.46) : Math.max(10, size * 0.58),
            lineHeight: size,
            fontWeight: 700,
            color: mark().onColor,
            fontFamily: FONT_SANS,
          }}
        >
          {mark().letter}
        </Text>
      }>
        {() => <Image src={mark().logo} style={{ width: size - 2, height: size - 2, objectFit: "contain" }} />}
      </If>
    </View>
  );
}

export function ThinkingDropdown(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const open = signal(false);
  const items = computed(() => thinkingOptions(wb));
  const current = () => wb.chat.thinkingLevel() || (wb.usesAcp()
    ? String(findAcpThoughtOption(wb.chat.configOptions())?.currentValue ?? "") : "high");
  const index = () => thinkingSliderIndex(current(), items());
  const active = () => items()[index()];
  const tone = () => active()?.level === "off" ? p.graphite : p.thinking;
  const apply = (next: number) => {
    const item = items()[next];
    if (item && item.level !== current()) void wb.setThinking(item.level);
  };
  const row = { flexDirection: "row", alignItems: "center" } as const;
  const count = () => Math.max(1, items().length);
  // 原生 Slider 的两端落在首尾标签中心，轨道、刻度与文字共用等分列。
  const inset = () => `${50 / count()}%` as const;
  // 每档一个对称波峰，随可用档位数调整采样密度，峰值始终对齐滑块。
  const wave = computed(() => {
    const half = Math.max(1, Math.floor(LAYOUT.actionMin / count() / 10));
    return Array.from({ length: 2 * half + 1 }, (_, j) => Math.cos((j - half) * Math.PI / (2 * half + 2)) ** 3);
  });
  return (
    <Popover open={open()} placement="top" align="start" offset={SPACE.sm} margin={SPACE.md}
      closeOnEscape closeOnPressOutside onOpenChange={({ open: next }) => open.set(next)}
      popupStyle={{ width: LAYOUT.actionMin + SPACE.xl, backgroundColor: p.paper, borderWidth: 1,
        borderColor: p.hairlineStrong, borderRadius: RADIUS.panel, borderCurve: "continuous", boxShadow: p.shadowPopover }}
      trigger={
        <View role="button" accessible focusable accessibilityLabel={tr("切换思考强度")}
          tooltip={tip(p, tr("思考强度 · %{level}", { level: active()?.label || current() }))}
          style={{ ...row, height: CONTROL.sm, gap: GAP.tight, paddingHorizontal: SPACE.xs, borderRadius: RADIUS.control,
            backgroundColor: open() ? p.thinkingBg : "transparent", ...EASE_OUT }}
          focusVisibleStyle={{ backgroundColor: p.ashActive }}
          hoverStyle={{ backgroundColor: p.ashHover }} activeStyle={{ backgroundColor: p.ashActive }}>
          <Icon icon={Brain} size={TYPE.body} style={{ color: tone(), flexShrink: 0 }} />
          <Text style={{ fontSize: TYPE.caption, fontWeight: 500, color: open() ? tone() : p.slate,
            fontFamily: FONT_SANS, maxWidth: CONTROL.lg * 2, numberOfLines: 1 }}>
            {active()?.label || current()}
          </Text>
          <Icon icon={open() ? ChevronUp : ChevronDown} size={TYPE.micro} style={{ color: p.mist, flexShrink: 0 }} />
        </View>
      }>
      <View style={{ padding: SPACE.md, gap: GAP.group }}>
        <View style={{ ...row, gap: GAP.related }}>
          <Icon icon={Brain} size={TYPE.title} style={{ color: tone(), flexShrink: 0 }} />
          <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong, fontFamily: FONT_SANS,
            flexShrink: 1, numberOfLines: 1 }}>
            {active() ? `${active().label} · ${active().level}` : tr("思考强度")}
          </Text>
          <Text style={{ flex: 1, textAlign: "right", fontSize: TYPE.caption, color: p.graphite,
            fontFamily: FONT_SANS, numberOfLines: 1 }}>{active()?.hint ?? ""}</Text>
        </View>
        <If when={items().length > 1}>
          <View style={{ gap: GAP.tight }}>
            <View style={{ height: SPACE.empty, justifyContent: "center" }}>
              <View style={{ ...row, position: "absolute", left: 0, right: 0, pointerEvents: "none" }}>
                <Each of={items()} key={item => item.level}>
                  {(item, i) => (
                    <View style={{ ...row, flex: 1, minWidth: 0, justifyContent: "space-around" }}>
                      <Each of={wave()}>
                        {(amplitude) => (
                          <View style={{ width: 3, borderRadius: RADIUS.pill,
                            height: item().level === "off" ? 3 : SPACE.xs + Math.round(amplitude() *
                              (SPACE.sm + SPACE.xl * i() / Math.max(1, count() - 1))),
                            maxHeight: i() === index() ? SPACE.lg : CONTROL.lg,
                            backgroundColor: i() <= index() && item().level !== "off" ? p.thinking : p.graphite,
                            opacity: i() === index() ? 1 : i() < index() ? 0.8 : 0.48, ...EASE_OUT }} />
                        )}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
              <View style={{ marginHorizontal: inset() }}>
                <Slider accessibilityLabel={tr("思考强度")} min={0} max={count() - 1} step={1} value={index()}
                  onChange={({ value }) => apply(typeof value === "number" ? value : value[0])}
                  style={{ width: "100%" }} trackStyle={{ height: SPACE.empty, justifyContent: "center" }}
                  indicatorStyle={{ height: SPACE.empty, backgroundColor: "transparent" }}
                  rangeStyle={{ backgroundColor: "transparent" }}
                  thumbStyle={{ width: CONTROL.sm, height: CONTROL.sm, borderRadius: RADIUS.pill,
                    backgroundColor: tone(), borderWidth: 2, borderColor: p.paper, boxShadow: p.shadowSegment }}
                  renderThumb={() => (
                    <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
                      <Icon icon={active()?.level === "off" ? Power : Sparkles} size={TYPE.body} style={{ color: p.paper }} />
                    </View>
                  )} />
              </View>
            </View>
            <View style={row}>
              <Each of={items()} key={item => item.level}>
                {(item, i) => (
                  <View role="button" accessible focusable accessibilityLabel={`${item().label}（${item().level}）`}
                    accessibilityState={{ selected: i() === index() }}
                    onPress={() => apply(i())} hoverStyle={{ backgroundColor: p.ashHover }}
                    style={{ flex: 1, minWidth: 0, height: CONTROL.sm, alignItems: "center", justifyContent: "center",
                      backgroundColor: i() === index() ? p.thinkingBg : "transparent",
                      borderRadius: RADIUS.control, ...EASE_OUT }}>
                    <Text style={{ fontSize: TYPE.caption, fontWeight: i() === index() ? 650 : 450,
                      color: i() === index() ? tone() : p.graphite, fontFamily: FONT_SANS, numberOfLines: 1 }}>
                      {item().label}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </View>
        </If>
      </View>
    </Popover>
  );
}

function AcpSwitch(props: { p: Palette; checked: boolean; label: string; onChange: (next: boolean) => void }) {
  const p = props.p;
  const trackHeight = 20;
  const thumbSize = 16;
  return (
    <Switch
      checked={props.checked}
      accessibilityLabel={props.label}
      onChange={({ checked }) => props.onChange(checked)}
      style={{
        width: 36,
        height: trackHeight,
        borderRadius: 999,
        padding: (trackHeight - thumbSize) / 2,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "flex-start",
        backgroundColor: props.checked ? p.brand : p.ashActive,
        flexShrink: 0,
        ...EASE_OUT,
      }}
      thumbStyle={{
        width: thumbSize,
        height: thumbSize,
        borderRadius: 999,
        backgroundColor: p.paper,
        boxShadow: p.shadowComposer,
        transform: props.checked ? "translateX(16px)" : "translateX(0px)",
        transitionProperty: "transform",
        transitionDuration: 200,
        transitionTimingFunction: "spring(360, 28)",
      }}
    />
  );
}

function groupAcpOptionValues(items: readonly AcpConfigOptionValue[]) {
  const groups: Array<{ group: string; items: AcpConfigOptionValue[] }> = [];
  for (const item of items) {
    const key = item.group ?? "";
    const existing = groups.find((g) => g.group === key);
    if (existing) existing.items.push(item);
    else groups.push({ group: key, items: [item] });
  }
  return groups;
}

export function AcpConfigOptionDropdown(props: {
  wb: Workbench;
  p: Palette;
  option: () => AcpConfigOption;
}) {
  const wb = props.wb;
  const p = props.p;
  const open = signal(false);
  const currentLabel = () => formatAcpConfigOptionValue(props.option());
  const groups = computed(() => groupAcpOptionValues(props.option().options ?? []));

  return (
    <Popover
      open={open()}
      placement="top"
      align="start"
      offset={SPACE.sm}
      margin={SPACE.md}
      closeOnEscape
      closeOnPressOutside
      onOpenChange={({ open: next }) => open.set(next)}
      popupStyle={{
        width: 280,
        backgroundColor: p.paper,
        borderWidth: 1,
        borderColor: p.hairlineStrong,
        borderRadius: RADIUS.panel,
        borderCurve: "continuous",
        boxShadow: p.shadowPopover,
        overflow: "hidden",
      }}
      trigger={
        <View
          testID={`acp-config-trigger-${props.option().id}`}
          role="button"
          accessible
          accessibilityLabel={tr('切换 %{name}', { name: props.option().name })}
          tooltip={tip(
            p,
            `${props.option().name}：${currentLabel()}${props.option().description ? ` · ${props.option().description}` : ""}`,
          )}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingHorizontal: SPACE.xs,
            paddingVertical: SPACE.xs,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            maxWidth: 150,
            backgroundColor: open() ? p.ashActive : "transparent",
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={Layers} size={12.5} style={{ color: open() ? p.inkStrong : p.graphite, flexShrink: 0 }} />
          <Text
            style={{
              fontSize: 12,
              lineHeight: 16,
              fontWeight: 500,
              color: open() ? p.inkStrong : p.slate,
              fontFamily: FONT_SANS,
              flexShrink: 1,
              numberOfLines: 1,
            }}
          >
            {shortAcpOptionLabel(currentLabel())}
          </Text>
          <Icon icon={open() ? ChevronUp : ChevronDown} size={11} style={{ color: p.mist, flexShrink: 0 }} />
        </View>
      }
    >
      <If when={open()}>
        {() => (
          <View style={{ width: "100%" }}>
            <View
              style={{
                paddingHorizontal: SPACE.md,
                paddingVertical: SPACE.sm,
                borderBottomWidth: 1,
                borderBottomColor: p.hairline,
                gap: 2,
              }}
            >
              <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.inkStrong, fontFamily: FONT_SANS }}>
                {props.option().name}
              </Text>
              <If when={!!props.option().description}>
                <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite, fontFamily: FONT_SANS, numberOfLines: 2 }}>
                  {props.option().description}
                </Text>
              </If>
            </View>
            <Scroll style={{ maxHeight: 280 }}>
              <View style={{ padding: SPACE.xs, gap: GAP.tight }}>
                <Each of={groups()} key={(g) => g.group || "__default__"}>
                  {(group) => (
                    <View style={{ gap: GAP.tight }}>
                      <If when={!!group().group}>
                        <Text
                          style={{
                            paddingHorizontal: SPACE.sm,
                            paddingTop: SPACE.xs,
                            fontSize: 11,
                            lineHeight: 14,
                            fontWeight: 600,
                            color: p.mist,
                            fontFamily: FONT_SANS,
                          }}
                        >
                          {group().group}
                        </Text>
                      </If>
                      <Each of={group().items} key={(item) => item.value}>
                        {(item) => {
                          const selected = () => String(props.option().currentValue) === item().value;
                          return (
                            <View
                              role="button"
                              accessible
                              accessibilityLabel={`${props.option().name} ${item().name}`}
                              onPress={() => {
                                open.set(false);
                                void wb.setConfigOption(props.option().id, item().value);
                              }}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: GAP.related,
                                paddingHorizontal: SPACE.sm,
                                paddingVertical: 6,
                                borderRadius: RADIUS.control,
                                borderCurve: "continuous",
                                backgroundColor: selected() ? p.brandSoft : "transparent",
                                ...EASE_OUT,
                              }}
                              hoverStyle={{ backgroundColor: selected() ? p.brandSoft : p.ash }}
                              activeStyle={{ backgroundColor: p.ashActive }}
                            >
                              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                <Text
                                  style={{
                                    fontSize: 12.5,
                                    lineHeight: 17,
                                    fontWeight: selected() ? 600 : 500,
                                    color: selected() ? p.inkStrong : p.charcoal,
                                    fontFamily: FONT_SANS,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {item().name}
                                </Text>
                                <If when={!!item().description}>
                                  <Text
                                    style={{
                                      fontSize: 11,
                                      lineHeight: 14,
                                      color: p.mist,
                                      fontFamily: FONT_SANS,
                                      numberOfLines: 2,
                                    }}
                                  >
                                    {item().description}
                                  </Text>
                                </If>
                              </View>
                              <ModelRateBadge p={p} rate={() => item().rate} />
                              <If when={selected()}>
                                <Icon icon={Check} size={13.5} style={{ color: p.brand, flexShrink: 0 }} />
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </View>
        )}
      </If>
    </Popover>
  );
}

export function AcpPresetsDropdown(props: {
  wb: Workbench;
  p: Palette;
  options: () => AcpConfigOption[];
  label: () => string;
}) {
  const wb = props.wb;
  const p = props.p;
  const open = signal(false);

  return (
    <Popover
      open={open()}
      placement="top"
      align="start"
      offset={SPACE.sm}
      margin={SPACE.md}
      closeOnEscape
      closeOnPressOutside
      onOpenChange={({ open: next }) => open.set(next)}
      popupStyle={{
        width: 320,
        backgroundColor: p.paper,
        borderWidth: 1,
        borderColor: p.hairlineStrong,
        borderRadius: RADIUS.panel,
        borderCurve: "continuous",
        boxShadow: p.shadowPopover,
        overflow: "hidden",
      }}
      trigger={
        <View
          testID="acp-presets-trigger"
          role="button"
          accessible
          accessibilityLabel={tr("ACP 预设参数")}
          tooltip={tip(p, tr("ACP 预设参数"))}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingHorizontal: SPACE.xs,
            paddingVertical: SPACE.xs,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            backgroundColor: open() ? p.ashActive : "transparent",
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={Settings} size={12.5} style={{ color: open() ? p.inkStrong : p.graphite, flexShrink: 0 }} />
          <Text
            style={{
              fontSize: 12,
              lineHeight: 16,
              fontWeight: 500,
              color: open() ? p.inkStrong : p.slate,
              fontFamily: FONT_SANS,
              numberOfLines: 1,
            }}
          >
            {props.label()}
          </Text>
          <Icon icon={open() ? ChevronUp : ChevronDown} size={11} style={{ color: p.mist, flexShrink: 0 }} />
        </View>
      }
    >
      <If when={open()}>
        {() => (
          <View style={{ width: "100%" }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: SPACE.md,
                paddingVertical: SPACE.sm,
                borderBottomWidth: 1,
                borderBottomColor: p.hairline,
              }}
            >
              <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.inkStrong, fontFamily: FONT_SANS }}>
                {tr('ACP 预设参数')}
              </Text>
              <Text style={{ fontSize: 11, lineHeight: 14, color: p.mist, fontFamily: FONT_SANS }}>
                {tr('%{count} 项', { count: props.options().length })}
              </Text>
            </View>
            <Scroll style={{ maxHeight: 340 }}>
              <View style={{ padding: SPACE.md, gap: GAP.group }}>
                <Each of={props.options()} key={(opt) => opt.id}>
                  {(opt) => {
                    const isBool = () => opt().type === "boolean" || typeof opt().currentValue === "boolean";
                    const choices = () => opt().lockedReason ? [] : opt().options ?? [];
                    const useChips = () =>
                      choices().length > 0 &&
                      choices().length <= 4 &&
                      choices().every((item) => !item.description && item.name.length <= 18);
                    return (
                      <View style={{ gap: GAP.tight }}>
                        <If
                          when={isBool()}
                          else={
                            <View style={{ gap: GAP.tight }}>
                              <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: GAP.related }}>
                                <Text
                                  style={{
                                    fontSize: 12,
                                    lineHeight: 16,
                                    fontWeight: 600,
                                    color: p.inkStrong,
                                    fontFamily: FONT_SANS,
                                    flex: 1,
                                    minWidth: 0,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {opt().name}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: 11,
                                    lineHeight: 14,
                                    color: p.graphite,
                                    fontFamily: FONT_SANS,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {formatAcpConfigOptionValue(opt())}
                                </Text>
                              </View>
                              <If when={!!opt().lockedReason || !!opt().description}>
                                <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite, fontFamily: FONT_SANS }}>
                                  {opt().lockedReason || opt().description}
                                </Text>
                              </If>
                              <If
                                when={useChips()}
                                else={
                                  <View style={{ gap: 2 }}>
                                    <Each of={choices()} key={(item) => item.value}>
                                      {(item) => {
                                        const selected = () => String(opt().currentValue) === item().value;
                                        return (
                                          <View
                                            role="button"
                                            accessible
                                            accessibilityLabel={`${opt().name} ${item().name}`}
                                            onPress={() => void wb.setConfigOption(opt().id, item().value)}
                                            style={{
                                              flexDirection: "row",
                                              alignItems: "center",
                                              gap: GAP.related,
                                              paddingHorizontal: SPACE.sm,
                                              paddingVertical: 5,
                                              borderRadius: RADIUS.control,
                                              borderCurve: "continuous",
                                              backgroundColor: selected() ? p.brandSoft : p.canvasRaised,
                                              borderWidth: 1,
                                              borderColor: selected() ? p.brandBorder : p.hairline,
                                              ...EASE_OUT,
                                            }}
                                            hoverStyle={{ backgroundColor: selected() ? p.brandSoft : p.ash }}
                                          >
                                            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                                              <Text
                                                style={{
                                                  fontSize: 12,
                                                  lineHeight: 16,
                                                  fontWeight: selected() ? 600 : 500,
                                                  color: selected() ? p.inkStrong : p.charcoal,
                                                  fontFamily: FONT_SANS,
                                                  numberOfLines: 1,
                                                }}
                                              >
                                                {item().name}
                                              </Text>
                                              <If when={!!item().description}>
                                                <Text
                                                  style={{
                                                    fontSize: 10.5,
                                                    lineHeight: 14,
                                                    color: p.mist,
                                                    fontFamily: FONT_SANS,
                                                    numberOfLines: 2,
                                                  }}
                                                >
                                                  {item().description}
                                                </Text>
                                              </If>
                                            </View>
                                            <If when={selected()}>
                                              <Icon icon={Check} size={12.5} style={{ color: p.brand, flexShrink: 0 }} />
                                            </If>
                                          </View>
                                        );
                                      }}
                                    </Each>
                                  </View>
                                }
                              >
                                {() => (
                                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.tight }}>
                                    <Each of={choices()} key={(item) => item.value}>
                                      {(item) => {
                                        const selected = () => String(opt().currentValue) === item().value;
                                        return (
                                          <View
                                            role="button"
                                            accessible
                                            accessibilityLabel={`${opt().name} ${item().name}`}
                                            onPress={() => void wb.setConfigOption(opt().id, item().value)}
                                            style={{
                                              height: 26,
                                              paddingHorizontal: SPACE.sm,
                                              borderRadius: RADIUS.control,
                                              borderCurve: "continuous",
                                              flexDirection: "row",
                                              alignItems: "center",
                                              gap: GAP.tight,
                                              backgroundColor: selected() ? p.brandSoft : p.ash,
                                              borderWidth: 1,
                                              borderColor: selected() ? p.brandBorder : "transparent",
                                              ...EASE_OUT,
                                            }}
                                            hoverStyle={{ backgroundColor: selected() ? p.brandSoft : p.ashHover }}
                                          >
                                            <Text
                                              style={{
                                                fontSize: 11.5,
                                                lineHeight: 15,
                                                fontWeight: selected() ? 600 : 500,
                                                color: selected() ? p.inkStrong : p.slate,
                                                fontFamily: FONT_SANS,
                                              }}
                                            >
                                              {item().name}
                                            </Text>
                                          </View>
                                        );
                                      }}
                                    </Each>
                                  </View>
                                )}
                              </If>
                            </View>
                          }
                        >
                          {() => (
                            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
                              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 600, color: p.inkStrong, fontFamily: FONT_SANS }}>
                                  {opt().name}
                                </Text>
                                <If when={!!opt().lockedReason || !!opt().description}>
                                  <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite, fontFamily: FONT_SANS }}>
                                    {opt().lockedReason || opt().description}
                                  </Text>
                                </If>
                              </View>
                              <If when={!opt().lockedReason} else={
                                <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>
                                  {formatAcpConfigOptionValue(opt())}
                                </Text>
                              }>
                                <AcpSwitch
                                  p={p}
                                  checked={Boolean(opt().currentValue)}
                                  label={opt().name}
                                  onChange={(checked) => void wb.setConfigOption(opt().id, checked)}
                                />
                              </If>
                            </View>
                          )}
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
          </View>
        )}
      </If>
    </Popover>
  );
}
