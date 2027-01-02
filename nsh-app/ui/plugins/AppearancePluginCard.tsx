import { openUrl, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Check, ChevronDown, Download, RefreshCw } from "nsh-icon-lucide";
import { tr } from "../i18n";
import { Icon } from "../icon";
import { BackgroundSettings } from "./BackgroundSettings";
import { Btn, inputStyle } from "../SettingsControls";
import { CONTROL, EASE_OUT, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, THEME_OPTIONS, TYPE, type Palette, type ThemeId } from "../theme";
import type { Workbench } from "../workbench";
import {
  DEFAULT_FONT_CHOICE, FONT_RECOMMENDATIONS, cleanFontFamilyInput, isRecommendedInstalled,
  resolveRecommendedFamily, type FontRecommendation, type FontTarget,
} from "./fontModel";
import {
  CONTENT_WIDTH_PLUGIN, FONT_MONO_PLUGIN, FONT_SANS_PLUGIN, MOTION_PLUGIN,
  TABS_PLUGIN, TAB_WIDTH_PLUGIN, type PluginPrefs,
} from "./registry";

const MAX_SHOWN_SYSTEM_FONTS = 12;

export const APPEARANCE_COPY = {
  builtin: "内置",
  themeTitle: "主题配色",
  fontTitle: "字体",
  fontDesc: "支持选择本机已安装字体或自定义字体名。默认不打包完整中文字库以减小体积，字形回退到系统中文字体。",
  uiFont: "界面字体",
  codeFont: "代码字体",
  currentLabel: "当前字体",
  defaultFont: "默认字体栈",
  resetDefault: "恢复默认",
  pickSystem: "从系统已安装字体中选择",
  collapseSystem: "收起系统字体列表",
  filterPlaceholder: "输入关键字筛选已安装字体，如 MiSans、雅黑、Noto",
  refresh: "刷新",
  loadingFonts: "正在读取系统已安装字体…",
  emptyFonts: "未枚举到系统字体，可在下方直接输入字体族名称。",
  customLabel: "自定义输入字体名",
  customPlaceholder: "输入字体族名称，例如 MiSans、霞鹜文楷、Maple Mono",
  apply: "应用",
  invalidCustom: "字体名无效：最长 80 字，且不能包含引号、分号、反斜杠或花括号。",
  previewSans: "PiDeck 字体预览 AaGg 0123 · 清晰阅读每一段回复",
  previewMono: "const answer = 42; // 代码与中文混排预览",
  showMoreMatches: "已显示前 12 个匹配（共 %{total} 个），继续输入关键字可缩小范围",
  noMatch: "没有匹配的已安装字体，可直接在下方输入完整字体名后点「应用」。",
  fontFoundInSystem: "已在本机字体列表中找到该字体族，当前正在使用。",
  fontNotInSystem: "未在本机字体列表中找到该名称：若刚下载安装，请点「刷新」确认字体族全名。",
  recommendTitle: "推荐字体（按需下载安装）",
  recommendDesc: "下载安装到系统后，点击右侧「使用」即可应用；未安装时也可先写入字体名，安装完成后即会命中。",
  download: "下载",
  use: "使用",
  installedTag: "本机已安装",
  appliedNotice: "已应用字体「%{name}」。",
  appliedUninstalledNotice: "已写入字体「%{name}」，尚未在本机字体列表中匹配到；安装完成后即生效。",
  downloadCopyHint: "已复制字体下载链接，请在浏览器中打开",
  motionTitle: "界面动效",
  tabModeTitle: "标签打开方式",
  tabWidthTitle: "标签宽度",
  contentWidthTitle: "会话宽度",
};

function Pill(props: {
  p: Palette;
  label: string;
  accessibilityLabel: string;
  selected: boolean;
  onPress: () => void;
}) {
  const { p } = props;
  return (
    <View
      role="button"
      accessible
      focusable
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      hoverStyle={{ borderColor: p.brand }}
      style={{
        height: CONTROL.md,
        minWidth: 88,
        paddingHorizontal: SPACE.md,
        flexDirection: "row",
        gap: GAP.tight,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: RADIUS.control,
        borderWidth: 1,
        borderColor: props.selected ? p.brandBorder : p.hairlineStrong,
        backgroundColor: props.selected ? p.brandSoft : p.paper,
        ...EASE_OUT,
      }}
    >
      {props.selected ? <Icon icon={Check} size={TYPE.control} style={{ color: p.brand }} /> : null}
      <Text style={{ fontSize: TYPE.control, fontWeight: props.selected ? 600 : 500, color: p.charcoal }}>{props.label}</Text>
    </View>
  );
}

function ChoicePills(props: {
  p: Palette;
  group: string;
  options: { id: string; label: string }[];
  current: () => string;
  onSelect: (id: string) => void;
}) {
  const { p } = props;
  return (
    <View style={{ gap: GAP.related }}>
      <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.charcoal }}>{tr(props.group)}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
        {props.options.map((item) => (
          <Pill
            p={p}
            label={tr(item.label)}
            accessibilityLabel={tr("%{plugin}：%{choice}", { plugin: tr(props.group), choice: tr(item.label) })}
            selected={props.current() === item.id}
            onPress={() => props.onSelect(item.id)}
          />
        ))}
      </View>
    </View>
  );
}

export function AppearancePluginCard(props: { wb: Workbench; p: Palette; description: string }) {
  const { wb, p } = props;
  const host = wb.plugins;
  const fontTarget = host.fontTarget;
  const customError = signal("");
  const pickerOpen = host.fontPickerOpen;
  const fontFilter = host.fontFilter;
  const notice = signal("");

  if (!host.systemFonts().length && !host.fontsLoading()) void host.loadFonts();

  const currentChoice = (target: FontTarget) => target === "sans" ? host.active().fontSansFamily : host.active().fontMonoFamily;
  const activeFontChoice = () => currentChoice(fontTarget());
  const customInput = signal(activeFontChoice() === DEFAULT_FONT_CHOICE ? "" : activeFontChoice());

  function selectFont(target: FontTarget, choice: string) {
    const key = target === "sans" ? FONT_SANS_PLUGIN : FONT_MONO_PLUGIN;
    host.configure(key, true, choice);
    customInput.set(choice === DEFAULT_FONT_CHOICE ? "" : choice);
    customError.set("");
  }

  function switchTarget(target: FontTarget) {
    fontTarget.set(target);
    customError.set("");
    notice.set("");
    const choice = currentChoice(target);
    customInput.set(choice === DEFAULT_FONT_CHOICE ? "" : choice);
  }

  function applyCustomFont() {
    const cleaned = cleanFontFamilyInput(customInput());
    if (!cleaned) {
      customError.set(tr(APPEARANCE_COPY.invalidCustom));
      return;
    }
    selectFont(fontTarget(), cleaned);
  }

  async function openDownload(item: FontRecommendation) {
    try {
      const result = await openUrl(item.url);
      if (!result.opened) throw new Error("unhandled");
    } catch {
      await wb.copyText(item.url, tr(APPEARANCE_COPY.downloadCopyHint));
    }
  }

  function useRecommendation(item: FontRecommendation) {
    const installed = host.systemFonts();
    const family = resolveRecommendedFamily(item, installed);
    switchTarget(item.target);
    selectFont(item.target, family);
    const found = isRecommendedInstalled(item, installed);
    notice.set(tr(found ? APPEARANCE_COPY.appliedNotice : APPEARANCE_COPY.appliedUninstalledNotice, { name: family }));
  }

  const filtered = () => {
    const query = fontFilter().trim().toLowerCase();
    const all = host.systemFonts();
    return query ? all.filter((font) => font.toLowerCase().includes(query)) : all;
  };

  const customStatus = () => {
    const choice = activeFontChoice();
    if (choice === DEFAULT_FONT_CHOICE) return "";
    if (host.fontsError()) return "";
    if (!host.systemFonts().length) return "";
    const found = host.systemFonts().some((font) => font.toLowerCase() === choice.toLowerCase());
    return tr(found ? APPEARANCE_COPY.fontFoundInSystem : APPEARANCE_COPY.fontNotInSystem);
  };

  const currentLabel = () => {
    const choice = activeFontChoice();
    return choice === DEFAULT_FONT_CHOICE ? tr(APPEARANCE_COPY.defaultFont) : choice;
  };

  const optsOf = (key: string, fallback: string) => {
    const prefs: PluginPrefs = host.prefs();
    return prefs[key]?.enabled === false ? fallback : (prefs[key]?.choice ?? fallback);
  };

  const themeOptions = THEME_OPTIONS.map(({ id, label }) => ({ id, label }));
  const motionOptions = [
    { id: "off", label: "关闭" },
    { id: "normal", label: "一般" },
    { id: "ultimate", label: "极致" },
  ];

  return (
    <View style={{ gap: GAP.group, padding: SPACE.lg, borderWidth: 1, borderRadius: RADIUS.panel, borderColor: p.hairline, backgroundColor: p.paper }}>
      {/* 卡片头 */}
      <View style={{ gap: GAP.tight }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
          <Text style={{ fontSize: TYPE.body, fontWeight: 600, color: p.ink }}>{tr("外观")}</Text>
          <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr(APPEARANCE_COPY.builtin)}</Text>
        </View>
        <Text style={{ fontSize: TYPE.control, lineHeight: 20, color: p.graphite }}>{props.description}</Text>
      </View>

      <View style={{ height: 1, backgroundColor: p.hairline }} />

      {/* 主题配色 */}
      <ChoicePills
        p={p}
        group={APPEARANCE_COPY.themeTitle}
        options={themeOptions}
        current={() => host.active().theme}
        onSelect={(id) => host.setTheme(id as ThemeId)}
      />

      <View style={{ height: 1, backgroundColor: p.hairline }} />

      <BackgroundSettings wb={wb} p={p} />
      <View style={{ height: 1, backgroundColor: p.hairline }} />

      {/* 字体 */}
      <View style={{ gap: GAP.group }}>
        <View style={{ gap: GAP.tight }}>
          <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.charcoal }}>{tr(APPEARANCE_COPY.fontTitle)}</Text>
          <Text style={{ fontSize: TYPE.caption, lineHeight: 17, color: p.graphite }}>{tr(APPEARANCE_COPY.fontDesc)}</Text>
        </View>

        {/* 实时预览 */}
        <View style={{ padding: SPACE.md, borderRadius: RADIUS.control, borderWidth: 1, borderColor: p.hairline, backgroundColor: p.codeSurface }}>
          <Text
            style={{
              fontFamily: fontTarget() === "sans" ? FONT_SANS : FONT_MONO,
              fontSize: TYPE.body,
              lineHeight: 22,
              color: p.codeInk,
            }}
          >
            <Text testID="appearance-font-preview">
              {tr(fontTarget() === "sans" ? APPEARANCE_COPY.previewSans : APPEARANCE_COPY.previewMono)}
            </Text>
          </Text>
        </View>

        {/* 目标切换与当前字体 */}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: GAP.related }}>
          <View style={{ flexDirection: "row", gap: GAP.related }}>
            <Pill p={p} label={tr(APPEARANCE_COPY.uiFont)} accessibilityLabel={tr("字体类型：界面字体")}
              selected={fontTarget() === "sans"} onPress={() => switchTarget("sans")} />
            <Pill p={p} label={tr(APPEARANCE_COPY.codeFont)} accessibilityLabel={tr("字体类型：代码字体")}
              selected={fontTarget() === "mono"} onPress={() => switchTarget("mono")} />
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexShrink: 1, minWidth: 0 }}>
            <Text style={{ fontSize: TYPE.caption, color: p.graphite, numberOfLines: 1 }}>
              {tr("%{label}：%{name}", { label: tr(APPEARANCE_COPY.currentLabel), name: currentLabel() })}
            </Text>
            <Btn p={p} small label={APPEARANCE_COPY.resetDefault} disabled={activeFontChoice() === DEFAULT_FONT_CHOICE}
              onPress={() => {
                notice.set("");
                selectFont(fontTarget(), DEFAULT_FONT_CHOICE);
              }} />
          </View>
        </View>

        {/* 系统字体选择 */}
        <View style={{ gap: GAP.related }}>
          <View
            role="button"
            accessible
            focusable
            testID="system-font-picker-toggle"
            accessibilityLabel={tr(pickerOpen() ? APPEARANCE_COPY.collapseSystem : APPEARANCE_COPY.pickSystem)}
            onPress={() => pickerOpen.set(!pickerOpen())}
            style={{
              minHeight: CONTROL.md,
              paddingHorizontal: SPACE.md,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: GAP.related,
              borderWidth: 1,
              borderRadius: RADIUS.control,
              borderColor: p.hairlineStrong,
              backgroundColor: p.paper,
              ...EASE_OUT,
            }}
            hoverStyle={{ backgroundColor: p.ashHover }}
          >
            <Text style={{ fontSize: TYPE.control, fontWeight: 500, color: p.charcoal }}>
              {tr(pickerOpen() ? APPEARANCE_COPY.collapseSystem : APPEARANCE_COPY.pickSystem)}
            </Text>
            <Icon icon={ChevronDown} size={14} style={{ color: p.graphite }} />
          </View>

          <If when={pickerOpen()}>
            <View style={{ gap: GAP.related, padding: SPACE.md, borderWidth: 1, borderRadius: RADIUS.control, borderColor: p.hairline, backgroundColor: p.canvas }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                <Input
                  testID="system-font-filter"
                  value={fontFilter()}
                  onChange={({ value }) => fontFilter.set(value)}
                  placeholder={tr(APPEARANCE_COPY.filterPlaceholder)}
                  style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
                />
                <Btn p={p} small icon={RefreshCw} label={APPEARANCE_COPY.refresh} accessibilityLabel={tr("刷新系统字体列表")}
                  onPress={() => void host.loadFonts(true)} />
              </View>
              <If when={host.fontsLoading()}>
                <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr(APPEARANCE_COPY.loadingFonts)}</Text>
              </If>
              <If when={!host.fontsLoading() && !!host.fontsError()}>
                <Text style={{ fontSize: TYPE.caption, color: p.warning }}>{host.fontsError()}</Text>
              </If>
              <If when={!host.fontsLoading() && filtered().length === 0}>
                <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr(fontFilter().trim() ? APPEARANCE_COPY.noMatch : APPEARANCE_COPY.emptyFonts)}</Text>
              </If>
              <View style={{ gap: 2 }}>
                <Each of={filtered().slice(0, MAX_SHOWN_SYSTEM_FONTS)} key={(font) => font}>
                  {(getFont) => {
                    const font = getFont();
                    const isSelected = () => activeFontChoice().toLowerCase() === font.toLowerCase();
                    return (
                      <View
                        role="button"
                        accessible
                        focusable
                        accessibilityLabel={tr("选择字体 %{name}", { name: font })}
                        accessibilityState={{ selected: isSelected() }}
                        onPress={() => {
                          selectFont(fontTarget(), font);
                        }}
                        hoverStyle={{ backgroundColor: p.ashHover }}
                        style={{
                          minHeight: 34,
                          paddingHorizontal: SPACE.sm,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: GAP.related,
                          borderRadius: RADIUS.xs,
                          backgroundColor: isSelected() ? p.brandSoft : "transparent",
                        }}
                      >
                        <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.control, lineHeight: 18, color: p.charcoal, fontFamily: FONT_SANS, numberOfLines: 1 }}>{font}</Text>
                        <Text style={{ fontSize: TYPE.caption, lineHeight: 16, color: p.graphite, fontFamily: font }}>Aa 123</Text>
                        <If when={isSelected()}><Icon icon={Check} size={14} style={{ color: p.brand }} /></If>
                      </View>
                    );
                  }}
                </Each>
              </View>
              <If when={filtered().length > MAX_SHOWN_SYSTEM_FONTS}>
                <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>
                  {tr(APPEARANCE_COPY.showMoreMatches, { total: filtered().length })}
                </Text>
              </If>
            </View>
          </If>
        </View>

        {/* 自定义输入 */}
        <View style={{ gap: GAP.related }}>
          <Text style={{ fontSize: TYPE.caption, fontWeight: 500, color: p.charcoal }}>{tr(APPEARANCE_COPY.customLabel)}</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
            <Input
              testID="custom-font-name-input"
              value={customInput()}
              onChange={({ value }) => {
                customInput.set(value);
                customError.set("");
              }}
              onSubmit={applyCustomFont}
              placeholder={tr(APPEARANCE_COPY.customPlaceholder)}
              style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
            />
            <Btn p={p} small tone="primary" label={APPEARANCE_COPY.apply} accessibilityLabel={tr("应用自定义字体")} onPress={applyCustomFont} />
          </View>
          <If when={!!customError()}>
            <Text style={{ fontSize: TYPE.caption, color: p.danger }}>{customError()}</Text>
          </If>
          <If when={!customError() && !!customStatus()}>
            <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{customStatus()}</Text>
          </If>
          <If when={!!notice()}>
            <Text style={{ fontSize: TYPE.caption, color: p.brand }}>{notice()}</Text>
          </If>
        </View>

        {/* 推荐字体 */}
        <View style={{ gap: GAP.related }}>
          <View style={{ gap: GAP.tight }}>
            <Text style={{ fontSize: TYPE.caption, fontWeight: 600, color: p.charcoal }}>{tr(APPEARANCE_COPY.recommendTitle)}</Text>
            <Text style={{ fontSize: TYPE.caption, lineHeight: 17, color: p.graphite }}>{tr(APPEARANCE_COPY.recommendDesc)}</Text>
          </View>
          <View style={{ borderWidth: 1, borderRadius: RADIUS.control, borderColor: p.hairline, paddingHorizontal: SPACE.md }}>
            <Each of={FONT_RECOMMENDATIONS} key={(item) => item.id}>
              {(getItem) => {
                const item = getItem();
                const installed = () => isRecommendedInstalled(item, host.systemFonts());
                return (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: GAP.related,
                      paddingVertical: SPACE.md,
                      borderTopWidth: item.id === FONT_RECOMMENDATIONS[0].id ? 0 : 1,
                      borderTopColor: p.hairline,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 180, gap: GAP.tight }}>
                      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: GAP.related }}>
                        <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.ink }}>{item.title}</Text>
                        <View style={{ paddingHorizontal: SPACE.xs, paddingVertical: 2, borderRadius: RADIUS.xs, backgroundColor: p.ash }}>
                          <Text style={{ fontSize: TYPE.micro, color: p.graphite }}>{item.tag}</Text>
                        </View>
                        <If when={installed()}>
                          <Text style={{ fontSize: TYPE.micro, color: p.success }}>{tr(APPEARANCE_COPY.installedTag)}</Text>
                        </If>
                      </View>
                      <Text style={{ fontSize: TYPE.caption, lineHeight: 17, color: p.graphite }}>{item.desc}</Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexShrink: 0 }}>
                      <Btn p={p} small icon={Download} label={APPEARANCE_COPY.download}
                        accessibilityLabel={tr("下载字体 %{name}", { name: item.title })}
                        onPress={() => void openDownload(item)} />
                      <Btn p={p} small label={APPEARANCE_COPY.use}
                        accessibilityLabel={tr("使用推荐字体 %{name}", { name: item.title })}
                        onPress={() => useRecommendation(item)} />
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </View>

      <View style={{ height: 1, backgroundColor: p.hairline }} />

      <ChoicePills
        p={p}
        group={APPEARANCE_COPY.motionTitle}
        options={motionOptions}
        current={() => optsOf(MOTION_PLUGIN, "normal")}
        onSelect={(id) => host.configure(MOTION_PLUGIN, true, id)}
      />

      <View style={{ height: 1, backgroundColor: p.hairline }} />

      <ChoicePills
        p={p}
        group={APPEARANCE_COPY.tabModeTitle}
        options={[{ id: "fixed", label: "固定" }, { id: "preview", label: "预览" }]}
        current={() => optsOf(TABS_PLUGIN, "fixed")}
        onSelect={(id) => host.configure(TABS_PLUGIN, true, id)}
      />

      <View style={{ height: 1, backgroundColor: p.hairline }} />

      <ChoicePills
        p={p}
        group={APPEARANCE_COPY.tabWidthTitle}
        options={[{ id: "standard", label: "标准" }, { id: "compact", label: "紧凑" }, { id: "wide", label: "宽松" }]}
        current={() => optsOf(TAB_WIDTH_PLUGIN, "standard")}
        onSelect={(id) => host.configure(TAB_WIDTH_PLUGIN, true, id)}
      />

      <View style={{ height: 1, backgroundColor: p.hairline }} />

      <ChoicePills
        p={p}
        group={APPEARANCE_COPY.contentWidthTitle}
        options={[{ id: "standard", label: "标准 720" }, { id: "wide", label: "宽屏 960" }, { id: "full", label: "铺满" }]}
        current={() => optsOf(CONTENT_WIDTH_PLUGIN, "standard")}
        onSelect={(id) => host.configure(CONTENT_WIDTH_PLUGIN, true, id)}
      />
    </View>
  );
}
