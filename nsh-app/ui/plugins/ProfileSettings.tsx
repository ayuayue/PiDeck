import { Scroll, Text, View } from "nsh";
import { PROFILES } from "./profiles";
import { Toggle } from "../SettingsToggle";
import { Check } from "nsh-icon-lucide";
import { tr } from "../i18n";
import { Icon } from "../icon";
import { CONTROL, GAP, RADIUS, SPACE, TYPE, type Palette } from "../theme";
import type { Workbench } from "../workbench";

export function ProfileSettings(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const profiles = wb.plugins.profiles;
  const panel = { padding: SPACE.lg, gap: GAP.group, borderWidth: 1, borderRadius: RADIUS.panel, borderColor: p.hairline, backgroundColor: p.paper } as const;
  return (
    <View testID="workspace-profiles" style={{ flex: 1, minHeight: 0, gap: GAP.group }}>
      <View style={{ gap: GAP.tight }}>
        <Text style={{ fontSize: TYPE.title, fontWeight: 600, color: p.inkStrong }}>{tr("工作区预设")}</Text>
        <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: p.slate }}>{tr("当前预设只作用于此窗口，不覆盖已保存的全局设置。切回常规工作台即可还原。")}</Text>
      </View>
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ gap: GAP.group, paddingBottom: SPACE.xl }}>
          <Each of={PROFILES} key={choice => choice.id}>
            {choice => {
              const item = choice();
              const active = () => profiles.current().id === item.id;
              return (
                <View role="button" accessible focusable accessibilityLabel={tr("工作区预设：%{name}", { name: tr(item.label) })}
                  accessibilityState={{ selected: active() }} onPress={() => profiles.select(item.id, wb.drawerOpen)}
                  style={{ ...panel, flexDirection: "row", alignItems: "center", minHeight: CONTROL.lg + SPACE.md * 2,
                    borderColor: active() ? p.brandBorder : p.hairline, backgroundColor: active() ? p.brandSoft : p.paper }}
                  hoverStyle={{ borderColor: p.brand }} focusVisibleStyle={{ borderColor: p.brand }}>
                  <View style={{ flex: 1, gap: GAP.tight }}>
                    <Text style={{ fontSize: TYPE.body, fontWeight: 600, color: p.ink }}>{tr(item.label)}</Text>
                    <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: p.graphite }}>{tr(item.description)}</Text>
                  </View>
                  <If when={active()}><Icon icon={Check} size={TYPE.title} style={{ color: p.brand }} /></If>
                </View>
              );
            }}
          </Each>
          <If when={profiles.current().id !== "default"}>
          {() => <View style={{ ...panel, gap: GAP.related }}>
            <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong }}>{tr("本地插件组合")}</Text>
            <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr("仅对当前预设隐藏已启用的本地插件；不会停用插件或改写全局设置。")}</Text>
            <Each of={profiles.local()} key={plugin => plugin.id + ":" + plugin.name}>
              {plugin => {
                const item = plugin();
                return (
                  <View style={{ minHeight: CONTROL.md, flexDirection: "row", alignItems: "center", gap: GAP.group }}>
                    <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.control, color: p.ink }}>{item.name} · {item.id}</Text>
                    <Toggle p={p} checked={profiles.included(item.id)} label={tr("在预设中使用%{name}", { name: item.name })}
                      onChange={checked => profiles.include(item.id, checked)} />
                  </View>
                );
              }}
            </Each>
            <If when={profiles.local().length === 0}>
              <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr("启用本地工作台插件后，可在预设中组合。")}</Text>
            </If>
          </View>}
          </If>
        </View>
      </Scroll>
    </View>
  );
}
