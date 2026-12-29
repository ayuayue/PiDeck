import { cleanup, computed, Image, keymap, List, Scroll, signal, Text, View, type ImageAsset, type InputRef } from "nsh";
import { Input, Popover, Slider } from "nsh/base";
import { Icon } from "./icon";
import { Check, ChevronDown, ChevronUp, Layers, Lightbulb, Search, Settings, Star, X } from "nsh-icon-lucide";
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
import type { ModelInfo } from "./api";
import type { Palette } from "./theme";
import { GAP, SPACE, EASE_OUT, FONT_MONO, FONT_SANS } from "./theme";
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
  if (!name) return "默认模型";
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
    color: "#4b525c",
    onColor: "#f7f6f2",
    acp,
  };
}

export function thinkingSliderIndex(level: string, levels: { level: string }[]): number {
  const index = levels.findIndex((item) => item.level === level);
  return index >= 0 ? index : Math.min(3, Math.max(0, levels.length - 1));
}

interface ModelSection {
  id: string;
  title: string;
  isFavorites: boolean;
  items: ModelInfo[];
}

function matchesModel(model: ModelInfo, needle: string): boolean {
  if (!needle) return true;
  const key = modelFavoriteKey(model.provider, model.id);
  const haystack = [
    model.name || "",
    model.id,
    model.provider,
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
  const matched = models.filter((model) => matchesModel(model, needle));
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
    sections.push({ id: "__favorites__", title: "已收藏", isFavorites: true, items: favItems });
  }
  if (!favoritesOnly) {
    const byProvider = new Map<string, ModelInfo[]>();
    for (const model of rest) {
      const provider = model.provider || "其他";
      const list = byProvider.get(provider);
      if (list) list.push(model);
      else byProvider.set(provider, [model]);
    }
    for (const [provider, items] of byProvider) {
      sections.push({ id: `provider:${provider}`, title: provider, isFavorites: false, items });
    }
  }
  return sections;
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
  const activeIndex = signal(0);
  let searchRef: InputRef | null = null;

  const sections = computed(() =>
    buildModelSections(wb.chat.models(), wb.favoriteModels(), query(), favoritesOnly()),
  );
  const flatModels = computed(() => sections().flatMap((section) => section.items));
  const favoriteSet = computed(() => new Set(wb.favoriteModels()));

  const pick = (model: ModelInfo) => {
    props.onClose();
    void wb.setModel(model.provider, model.id);
  };

  const moveActive = (delta: number) => {
    const list = flatModels();
    if (list.length === 0) return;
    const next = (activeIndex() + delta + list.length) % list.length;
    activeIndex.set(next);
  };

  const pickActive = () => {
    const list = flatModels();
    if (list.length === 0) return;
    const target = list[Math.min(activeIndex(), list.length - 1)];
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
          <Icon icon={Search} size={13} style={{ color: p.mist, flexShrink: 0 }} />
          <Input
            ref={(ref) => {
              searchRef = ref;
              props.onSearchRef?.(ref);
            }}
            autoFocus={props.autoFocus}
            accessibilityLabel="搜索模型"
            value={query()}
            placeholder="搜索模型或供应商…"
            submitBehavior="submit"
            onSubmit={pickActive}
            onChange={({ value }) => {
              query.set(value);
              activeIndex.set(0);
            }}
            style={{
              flex: 1,
              height: 26,
              backgroundColor: "transparent",
              color: p.inkStrong,
              fontSize: 12.5,
              lineHeight: 18,
              fontFamily: FONT_SANS,
              placeholderColor: p.mist,
              caretColor: p.brand,
            }}
          />
          <If when={query().length > 0}>
            <View
              role="button"
              accessible
              accessibilityLabel="清空模型搜索"
              onPress={() => {
                query.set("");
                activeIndex.set(0);
                searchRef?.focus();
              }}
              style={{
                width: 22,
                height: 22,
                borderRadius: 6,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
              hoverStyle={{ backgroundColor: p.ashHover }}
            >
              <Icon icon={X} size={11.5} style={{ color: p.mist }} />
            </View>
          </If>
          <View
            role="button"
            accessible
            accessibilityLabel={favoritesOnly() ? "显示全部模型" : "仅看收藏模型"}
            tooltip={tip(p, favoritesOnly() ? "显示全部模型" : "仅看收藏模型")}
            onPress={() => {
              favoritesOnly.set(!favoritesOnly());
              activeIndex.set(0);
            }}
            style={{
              height: 24,
              paddingHorizontal: SPACE.sm,
              borderRadius: 6,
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
              收藏
            </Text>
          </View>
        </View>

        {/* 模型列表 */}
        <If
          when={flatModels().length > 0}
          else={
            <View style={{ alignItems: "center", justifyContent: "center", gap: GAP.related, paddingVertical: SPACE.gutter, paddingHorizontal: SPACE.lg }}>
              <If when={wb.catalogSyncing() && wb.chat.models().length === 0}>
                <Spinner p={p} color={p.brand} size={13} />
              </If>
              <Text style={{ fontSize: 12, lineHeight: 17, color: p.mist, fontFamily: FONT_SANS }}>
                {wb.catalogSyncing() && wb.chat.models().length === 0
                  ? "正在同步模型列表…"
                  : favoritesOnly() && wb.favoriteModels().length === 0
                    ? "暂无收藏模型，点击星标即可收藏"
                    : "没有匹配的模型"}
              </Text>
            </View>
          }
        >
          {() => (
            <Scroll style={{ maxHeight: props.maxListHeight ?? 300 }}>
              <View style={{ padding: SPACE.xs, gap: GAP.group }}>
                <Each of={sections()} key={(section) => section.id}>
                  {(section) => (
                    <View style={{ gap: GAP.tight }}>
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
                          <If when={!!providerMark(section().title).logo} else={<Icon icon={Layers} size={14} style={{ color: p.graphite }} />}>
                            <ProviderBadge provider={section().title} size={14} />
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
                            color: section().isFavorites ? p.warning : p.mist,
                            fontFamily: FONT_SANS,
                          }}
                        >
                          {section().title}
                        </Text>
                        <Text
                          style={{
                            fontSize: 10.5,
                            lineHeight: 14,
                            color: p.mist,
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {section().items.length}
                        </Text>
                      </View>
                      <List
                        each={section().items}
                        keyExtractor={(model) => modelFavoriteKey(model.provider, model.id)}
                        viewport="parent"
                        estimatedItemSize={43}
                        contentStyle={{ gap: GAP.tight }}
                      >
                        {(model) => {
                          const key = () => modelFavoriteKey(model().provider, model().id);
                          const isFav = () => favoriteSet().has(key());
                          const isSelected = () =>
                            !!wb.chat.model() &&
                            wb.chat.model()?.provider === model().provider &&
                            wb.chat.model()?.id === model().id;
                          const isActive = () => {
                            const list = flatModels();
                            const cur = list[Math.min(activeIndex(), Math.max(0, list.length - 1))];
                            return !!cur && cur.provider === model().provider && cur.id === model().id;
                          };
                          const label = () => model().name || model().id;

                          return (
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                minHeight: 38,
                                borderRadius: 8,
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
                                accessibilityLabel={label()}
                                onPress={() => pick(model())}
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: GAP.related,
                                  paddingLeft: SPACE.sm,
                                  paddingRight: SPACE.xs,
                                  paddingVertical: SPACE.xs,
                                }}
                              >
                                <ProviderBadge provider={model().provider} modelId={model().id} name={label()} />
                                <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                                  <Text
                                    style={{
                                      fontSize: 12.5,
                                      lineHeight: 17,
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
                                      fontSize: 11,
                                      lineHeight: 14,
                                      color: p.mist,
                                      fontFamily: FONT_SANS,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {`${section().isFavorites ? `${model().provider} · ` : ""}${model().id}${model().reasoning ? " · 推理" : ""}`}
                                  </Text>
                                </View>
                                <If when={isSelected()}>
                                  <Icon icon={Check} size={13.5} style={{ color: p.brand, flexShrink: 0 }} />
                                </If>
                              </View>
                              <View
                                role="button"
                                accessible
                                accessibilityLabel={isFav() ? `取消收藏 ${label()}` : `收藏 ${label()}`}
                                tooltip={tip(p, isFav() ? "取消收藏" : "收藏模型")}
                                onPress={() => void wb.toggleFavoriteModel(model().provider, model().id)}
                                style={{
                                  width: 28,
                                  height: 28,
                                  marginRight: SPACE.xs,
                                  borderRadius: 6,
                                  alignItems: "center",
                                  justifyContent: "center",
                                  flexShrink: 0,
                                  ...EASE_OUT,
                                }}
                                hoverStyle={{ backgroundColor: p.ashHover }}
                                activeStyle={{ backgroundColor: p.ashActive }}
                              >
                                <Icon
                                  icon={isFav() ? StarFilled : Star}
                                  size={13}
                                  style={{ color: isFav() ? p.warning : p.mist }}
                                />
                              </View>
                            </View>
                          );
                        }}
                      </List>
                    </View>
                  )}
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
            accessibilityLabel="管理模型与供应商"
            onPress={() => {
              props.onClose();
              wb.settingsCategory.set("models");
              wb.settingsOpen.set(true);
            }}
            style={{
              flex: 1,
              height: 26,
              paddingHorizontal: SPACE.sm,
              borderRadius: 6,
              flexDirection: "row",
              alignItems: "center",
              gap: GAP.tight,
              ...EASE_OUT,
            }}
            hoverStyle={{ backgroundColor: p.ashHover }}
            activeStyle={{ backgroundColor: p.ashActive }}
          >
            <Icon icon={Settings} size={12.5} style={{ color: p.graphite }} />
            <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.slate, fontFamily: FONT_SANS }}>
              模型与供应商设置…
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
}) {
  const wb = props.wb;
  const p = props.p;
  const open = signal(false);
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
        if (next && wb.chat.models().length === 0) {
          void wb.syncModelCatalog({ silent: true });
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
        borderRadius: 12,
        borderCurve: "continuous",
        boxShadow: p.shadowPopover,
        overflow: "hidden",
      }}
      trigger={
        <View
          role="button"
          accessible
          accessibilityLabel="切换模型"
          tooltip={tip(p, "切换模型")}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingHorizontal: SPACE.xs,
            paddingVertical: SPACE.xs,
            borderRadius: 8,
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
            provider={wb.chat.model()?.provider || ""}
            modelId={wb.chat.model()?.id}
            name={props.displayName()}
            size={16}
          />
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
            {shortModelName(props.displayName())}
          </Text>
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
            fontSize: mark().letter.length > 1 ? Math.max(7, size * 0.38) : Math.max(9, size * 0.52),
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

export function ThinkingPanel(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const current = wb.chat.thinkingLevel;
  const items = () => {
    const activeLevels = wb.thinkingLevels();
    const visible =
      activeLevels.length > 0
        ? THINKING_LEVELS.filter((item) => activeLevels.includes(item.level))
        : THINKING_LEVELS;
    return visible.length > 0 ? visible : THINKING_LEVELS;
  };
  const index = () => thinkingSliderIndex(current() || "high", items());
  const active = () => items()[index()] ?? items()[0];
  const progress = () => index() / Math.max(1, items().length - 1);
  const apply = (next: number) => {
    const list = items();
    const item = list[Math.max(0, Math.min(list.length - 1, Math.round(next)))];
    if (item && item.level !== (current() || "high")) void wb.setThinking(item.level);
  };
  return (
    <View style={{ width: "100%", padding: SPACE.md, gap: GAP.group }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
        <Icon icon={Lightbulb} size={14} style={{ color: p.graphite, flexShrink: 0 }} />
        <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
          <Text style={{ fontSize: 13, lineHeight: 17, fontWeight: 600, color: p.inkStrong, fontFamily: FONT_SANS, numberOfLines: 1 }}>
            {active() ? `${active().label} · ${active().level}` : "思考强度"}
          </Text>
          <Text style={{ fontSize: 11, lineHeight: 14, color: p.mist, fontFamily: FONT_SANS, numberOfLines: 1 }}>
            {active()?.hint ?? ""}
          </Text>
        </View>
      </View>
      <View style={{ position: "relative", height: 16, justifyContent: "center" }}>
        <Slider
          accessibilityLabel="思考强度"
          min={0}
          max={Math.max(0, items().length - 1)}
          step={1}
          value={index()}
          disabled={items().length < 2}
          onChange={({ value }) => apply(typeof value === "number" ? value : value[0])}
          style={{ width: "100%" }}
          trackClass="h-4 justify-center"
          indicatorStyle={{ height: 10, borderRadius: 999, backgroundColor: p.ashActive }}
          rangeStyle={{
            borderRadius: 999,
            backgroundImage: `linear-gradient(90deg, ${p.success}, color-mix(in srgb, ${p.success}, ${p.info} ${Math.round(progress() * 100)}%))`,
          }}
          thumbStyle={{
            width: 16,
            height: 16,
            borderRadius: 8,
            backgroundColor: p.paper,
            borderWidth: 2,
            borderColor: p.accent,
            boxShadow: p.shadowCard,
          }}
        />
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: GAP.related }}>
        <Each of={items()} key={(item) => item.level}>
          {(item, i) => (
            <View
              role="button"
              accessible
              accessibilityLabel={`${item().label}（${item().level}）`}
              onPress={() => apply(i())}
              style={{
                flex: 1,
                height: 22,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text
                style={{
                  fontSize: 10,
                  lineHeight: 13,
                  fontWeight: i() === index() ? 650 : 450,
                  color: i() === index() ? p.inkStrong : p.mist,
                  fontFamily: FONT_SANS,
                }}
              >
                {item().label}
              </Text>
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}

export function ThinkingDropdown(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const open = signal(false);
  const current = wb.chat.thinkingLevel;

  const levels = computed(() => {
    const activeLevels = wb.thinkingLevels();
    const visible =
      activeLevels.length > 0
        ? THINKING_LEVELS.filter((item) => activeLevels.includes(item.level))
        : THINKING_LEVELS;
    return visible.length > 0 ? visible : THINKING_LEVELS;
  });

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
        borderRadius: 12,
        borderCurve: "continuous",
        boxShadow: p.shadowPopover,
        overflow: "hidden",
      }}
      trigger={
        <View
          role="button"
          accessible
          accessibilityLabel="切换思考强度"
          tooltip={tip(p, "思考强度")}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingHorizontal: SPACE.xs,
            paddingVertical: SPACE.xs,
            borderRadius: 8,
            borderCurve: "continuous",
            backgroundColor: open() ? p.ashActive : "transparent",
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={Lightbulb} size={12.5} style={{ color: open() ? p.thinking : p.graphite, flexShrink: 0 }} />
          {() => {
            const items = levels();
            const index = thinkingSliderIndex(current() || "high", items);
            const active = items[index] ?? items[0];
            return (
              <Text
                style={{
                  fontSize: 12,
                  lineHeight: 16,
                  fontWeight: 500,
                  color: open() ? p.inkStrong : p.slate,
                  fontFamily: FONT_SANS,
                }}
              >
                {active?.label || current() || "high"}
              </Text>
            );
          }}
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
      <ThinkingPanel wb={wb} p={p} />
    </Popover>
  );
}
