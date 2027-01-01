import { computed, linkedSignal, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { tr } from "./i18n";
import { DEFAULT_LOCAL_FEED_URL } from "./nativeUpdater";
import { Btn, inputStyle, Row } from "./SettingsControls";
import { Toggle } from "./SettingsToggle";
import { CONTROL, FONT_MONO, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { DEFAULT_RELEASE_SOURCE, PUBLIC_RELEASE_SOURCES, selectedUpdateSource, UPDATE_SOURCE_NAMES, type UpdateSource } from "./updateSources";
import type { Workbench } from "./workbench";

export function UpdateSourceSettings(props: { wb: Workbench; p: Palette }) {
  const { wb, p: palette } = props;
  const status = () => wb.updater.status();
  const source = () => selectedUpdateSource(status() ?? {});
  const busy = () => wb.updater.busy();
  const canSwitch = () => busy() === "" || busy() === "download";
  const configOpen = signal(false);
  const savedCustom = computed(() => status()?.customFeedUrl ?? "");
  const savedCnb = computed(() => status()?.cnbRepo ?? "");
  const customDraft = linkedSignal(() => savedCustom());
  const cnbDraft = linkedSignal(() => savedCnb());
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: palette.hairline }}>
      <View style={{ padding: SPACE.lg, gap: GAP.group }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
          <Text style={{ fontSize: TYPE.control, fontWeight: 500, color: palette.charcoal }}>{tr("首选更新源")}</Text>
          <Btn p={palette} small tone="ghost" label={configOpen() ? "收起配置" : "配置更新源"}
            onPress={() => configOpen.set(!configOpen())} accessibilityLabel="配置更新源" />
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
          <Each of={([...PUBLIC_RELEASE_SOURCES, "custom"] as UpdateSource[])} key={(id) => `${id}:${source()}:${canSwitch()}:${status()?.cnbRepo}:${status()?.customFeedUrl}`}>
            {(getId) => {
              const id = getId();
              return (
                <Button
                  accessibilityLabel={tr("选择更新源 %{source}", { source: UPDATE_SOURCE_NAMES[id] })}
                  selected={source() === id}
                  disabled={!canSwitch() || (id === "cnb" && !status()?.cnbRepo) || (id === "custom" && !status()?.customFeedUrl)}
                  onPress={() => void wb.updateUpdaterPrefs({ updateSource: id })}
                  style={{ height: CONTROL.sm, paddingHorizontal: SPACE.sm, justifyContent: "center", borderRadius: RADIUS.control }}
                  selectedStyle={{ backgroundColor: palette.accentSoft, borderColor: palette.ink, borderWidth: 1 }}
                  hoverStyle={{ backgroundColor: palette.ashHover }} focusVisibleStyle={{ borderColor: palette.inkStrong, borderWidth: 2 }}
                  disabledStyle={{ opacity: 0.45 }}>
                  <Text style={{ fontSize: TYPE.caption, fontWeight: 500, color: source() === id ? palette.inkStrong : palette.graphite }}>
                    {id === "custom" ? tr("自定义更新源") : UPDATE_SOURCE_NAMES[id]}
                  </Text>
                </Button>
              );
            }}
          </Each>
        </View>
        <If when={configOpen()}>
          <View style={{ gap: GAP.group }}>
            <View style={{ gap: GAP.related }}>
              <Text style={{ fontSize: TYPE.caption, fontWeight: 500, color: palette.charcoal }}>{tr("CNB 仓库")}</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                <Input
                  value={cnbDraft()} placeholder={tr("组织/仓库（尚未配置）")} accessibilityLabel={tr("CNB 更新仓库")}
                  onChange={({ value }) => cnbDraft.set(value)}
                  style={{ ...inputStyle(palette), flex: 1, minWidth: 0, height: CONTROL.md, fontFamily: FONT_MONO }}
                />
                <Btn p={palette} small label="应用" disabled={!canSwitch() || cnbDraft().trim() === (status()?.cnbRepo ?? "")}
                  onPress={() => void wb.updateUpdaterPrefs({ cnbRepo: cnbDraft().trim() })} accessibilityLabel="保存 CNB 更新仓库" />
              </View>
              <Text style={{ fontSize: TYPE.micro, color: palette.graphite }}>{tr("发布到 CNB 需要注册；配置公开分发仓库后才启用此源。")}</Text>
            </View>
            <View style={{ gap: GAP.related }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
                <Text style={{ fontSize: TYPE.caption, fontWeight: 500, color: palette.charcoal }}>{tr("自定义更新源")}</Text>
                <Btn p={palette} small tone="ghost" label="本机 4173" disabled={!canSwitch()}
                  onPress={() => void wb.updateUpdaterPrefs({ customFeedUrl: DEFAULT_LOCAL_FEED_URL, updateSource: "custom" })} accessibilityLabel="使用本机测试更新源" />
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                <Input value={customDraft()} placeholder={tr("自定义 latest.json 地址")} accessibilityLabel={tr("自定义更新源地址")}
                  onChange={({ value }) => customDraft.set(value)}
                  style={{ ...inputStyle(palette), flex: 1, minWidth: 0, height: CONTROL.md, fontFamily: FONT_MONO }} />
                <Btn p={palette} small label="应用" disabled={!canSwitch() || customDraft().trim() === (status()?.customFeedUrl ?? "")}
                  onPress={() => void wb.updateUpdaterPrefs({ customFeedUrl: customDraft().trim(), updateSource: customDraft().trim() ? "custom" : DEFAULT_RELEASE_SOURCE })} accessibilityLabel="保存自定义更新源" />
                <If when={!!status()?.customFeedUrl}>
                  <Btn p={palette} small tone="ghost" label="清空" disabled={!canSwitch()}
                    onPress={() => void wb.updateUpdaterPrefs({ customFeedUrl: "", updateSource: DEFAULT_RELEASE_SOURCE })} accessibilityLabel="清空自定义更新源" />
                </If>
              </View>
            </View>
            <View style={{ padding: SPACE.sm, borderRadius: RADIUS.control, backgroundColor: palette.ash }}>
              <Text style={{ fontSize: TYPE.micro, color: palette.graphite }}>{tr("自定义源独立使用，不自动切换到公开源；代码包下载无法中断，换源将在本次下载结束后执行。")}</Text>
            </View>
          </View>
        </If>
      </View>
      <Row p={palette} title="失败时自动换源" desc={source() === "custom" ? "自定义更新源独立使用，不自动切换到公开源。" : "检测和下载遇到网络错误或限流时，依次尝试其他已配置的源。"}>
        <Toggle p={palette} checked={source() !== "custom" && status()?.autoFallback !== false} disabled={busy() !== "" || source() === "custom"}
          onChange={(value) => void wb.updateUpdaterPrefs({ autoFallback: value })} label="失败时自动换源" />
      </Row>
    </View>
  );
}
