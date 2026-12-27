import { cleanup, computed, keymap, Scroll, signal, Text, View, type InputRef } from "nsh";
import { Input, Popover } from "nsh/base";
import { Icon } from "./icon";
import { Check, ChevronDown, ChevronUp, Lightbulb, Search, Sparkles, Star, X } from "nsh-icon-lucide";
import type { ModelInfo } from "./api";
import type { Palette } from "./theme";
import { EASE_OUT, FONT_MONO, FONT_SANS } from "./theme";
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
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 8,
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
              paddingHorizontal: 2,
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
              paddingHorizontal: 7,
              borderRadius: 6,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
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
            <View style={{ alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 28, paddingHorizontal: 16 }}>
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
              <View style={{ padding: 6, gap: 6 }}>
                <Each of={sections()} key={(section) => section.id}>
                  {(section) => (
                    <View style={{ gap: 2 }}>
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 5,
                          paddingHorizontal: 8,
                          paddingTop: 4,
                          paddingBottom: 2,
                        }}
                      >
                        <If when={section().isFavorites}>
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
                      <Each of={section().items} key={(model) => `${section().id}:${model.provider}/${model.id}`}>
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
                                  gap: 8,
                                  paddingLeft: 9,
                                  paddingRight: 4,
                                  paddingVertical: 6,
                                }}
                              >
                                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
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
                                  marginRight: 4,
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
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          )}
        </If>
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
      offset={8}
      margin={12}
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
            gap: 5,
            paddingHorizontal: 8,
            paddingVertical: 5,
            borderRadius: 8,
            borderCurve: "continuous",
            maxWidth: 220,
            backgroundColor: open() ? p.ashActive : "transparent",
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={Sparkles} size={12.5} style={{ color: open() ? p.inkStrong : p.graphite, flexShrink: 0 }} />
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
      offset={8}
      margin={12}
      closeOnEscape
      closeOnPressOutside
      onOpenChange={({ open: next }) => open.set(next)}
      popupStyle={{
        width: 228,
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
            gap: 5,
            paddingHorizontal: 8,
            paddingVertical: 5,
            borderRadius: 8,
            borderCurve: "continuous",
            backgroundColor: open() ? p.ashActive : "transparent",
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={Lightbulb} size={12.5} style={{ color: open() ? p.thinking : p.graphite, flexShrink: 0 }} />
          <Text
            style={{
              fontSize: 12,
              lineHeight: 16,
              fontWeight: 500,
              color: open() ? p.inkStrong : p.slate,
              fontFamily: FONT_SANS,
            }}
          >
            {current() || "high"}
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
      <View style={{ width: "100%" }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 11,
            paddingVertical: 8,
            borderBottomWidth: 1,
            borderBottomColor: p.hairline,
            backgroundColor: p.canvasRaised,
          }}
        >
          <Icon icon={Lightbulb} size={12} style={{ color: p.thinking, flexShrink: 0 }} />
          <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, color: p.graphite, fontFamily: FONT_SANS }}>
            思考强度
          </Text>
        </View>
        <View style={{ padding: 5, gap: 2 }}>
          <Each of={levels()} key={(item) => item.level}>
            {(item) => {
              const selected = () => (current() || "high") === item().level;
              return (
                <View
                  role="button"
                  accessible
                  accessibilityLabel={`${item().label}（${item().level}）`}
                  onPress={() => {
                    open.set(false);
                    void wb.setThinking(item().level);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 9,
                    paddingVertical: 6,
                    borderRadius: 7,
                    borderCurve: "continuous",
                    backgroundColor: selected() ? p.brandSoft : "transparent",
                    ...EASE_OUT,
                  }}
                  hoverStyle={{ backgroundColor: selected() ? p.brandSoft : p.ash }}
                  activeStyle={{ backgroundColor: p.ashActive }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                    <Text
                      style={{
                        fontSize: 12.5,
                        lineHeight: 17,
                        fontWeight: selected() ? 600 : 500,
                        color: selected() ? p.inkStrong : p.charcoal,
                        fontFamily: FONT_SANS,
                      }}
                    >
                      {`${item().label}（${item().level}）`}
                    </Text>
                    <Text style={{ fontSize: 11, lineHeight: 14, color: p.mist, fontFamily: FONT_SANS }}>
                      {item().hint}
                    </Text>
                  </View>
                  <If when={selected()}>
                    <Icon icon={Check} size={13.5} style={{ color: p.brand, flexShrink: 0 }} />
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </View>
    </Popover>
  );
}
