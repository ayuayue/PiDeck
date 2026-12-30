import { reduceMotion, Scroll, Text, View } from "nsh";
import { Toggle } from "../SettingsToggle";
import { Check } from "nsh-icon-lucide";
import { Icon } from "../icon";
import { CONTROL, GAP, RADIUS, SPACE, TYPE, type Palette } from "../theme";
import type { Workbench } from "../workbench";
import { preference, type Plugin } from "./registry";

export const pluginCopy = {
  category: { label: "界面插件", title: "界面插件", hint: "管理主题、动效和本地界面扩展", subtitle: "启停插件或调整选项，立即生效并自动保存" },
  local: "本地插件", builtin: "内置", enabled: "已启用", disabled: "已停用",
  reload: "重新扫描", hint: "将 JSON 清单放入以下目录后重新扫描。目录不存在时请先创建。",
  reduced: "系统已开启减少动态效果，动效暂不播放。",
  directory: (path?: string) => path ? path + (path.includes("\\") ? "\\" : "/") + "ui-plugins" : "",
  toggle: (name: string) => `启用${name}`,
};

function PluginRow(props: { wb: Workbench; p: Palette; plugin: Plugin }) {
  const { p, plugin } = props;
  const host = props.wb.plugins;
  const state = () => preference(plugin, host.prefs());
  return (
    <View style={{ gap: GAP.group, padding: SPACE.lg, borderWidth: 1, borderRadius: RADIUS.panel, borderColor: p.hairline, backgroundColor: p.paper }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.group }}>
        <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
            <Text style={{ fontSize: TYPE.body, fontWeight: 600, color: p.ink, flexShrink: 1 }}>{plugin.name}</Text>
            <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{plugin.builtin ? pluginCopy.builtin : plugin.id}</Text>
          </View>
          <Text style={{ fontSize: TYPE.control, lineHeight: 20, color: p.slate }}>{plugin.description}</Text>
        </View>
        <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{state().enabled ? pluginCopy.enabled : pluginCopy.disabled}</Text>
        <Toggle p={p} checked={state().enabled} label={pluginCopy.toggle(plugin.name)}
          onChange={(checked) => host.configure(plugin.id, checked)} />
      </View>
      <If when={state().enabled}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
          {plugin.choices.map((item) => {
            const selected = () => state().choice.id === item.id;
            return (
              <View role="button" accessible focusable accessibilityLabel={`${plugin.name}：${item.label}`}
                accessibilityState={{ selected: selected() }} onPress={() => host.configure(plugin.id, true, item.id)}
                style={{ height: CONTROL.md, minWidth: 88, paddingHorizontal: SPACE.md, flexDirection: "row", gap: GAP.tight,
                  alignItems: "center", justifyContent: "center", borderRadius: RADIUS.control, borderWidth: 1,
                  borderColor: selected() ? p.brandBorder : p.hairlineStrong, backgroundColor: selected() ? p.brandSoft : p.paper }}
                hoverStyle={{ borderColor: p.brand }}>
                <If when={selected()}><Icon icon={Check} size={TYPE.control} style={{ color: p.brand }} /></If>
                <Text style={{ fontSize: TYPE.control, fontWeight: selected() ? 600 : 500, color: p.charcoal }}>{item.label}</Text>
              </View>
            );
          })}
        </View>
      </If>
    </View>
  );
}

export function PluginSettings(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const host = wb.plugins;
  return (
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding: SPACE.panel, gap: GAP.block }}>
        <If when={!!host.error() || reduceMotion()}>
          <Text style={{ fontSize: TYPE.control, color: p.warning }}>{host.error() || pluginCopy.reduced}</Text>
        </If>
        <Each of={host.catalog().plugins} key={(plugin) => JSON.stringify(plugin)}>
          {(plugin) => <PluginRow wb={wb} p={p} plugin={plugin()} />}
        </Each>
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.group }}>
          <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
            <Text style={{ fontSize: TYPE.body, fontWeight: 600, color: p.ink }}>{pluginCopy.local}</Text>
            <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: p.graphite }}>{pluginCopy.hint}</Text>
            <Text style={{ fontSize: TYPE.caption, color: p.slate }}>{pluginCopy.directory(wb.settings()?.paths.stateDir)}</Text>
          </View>
          <View accessible focusable role="button" accessibilityLabel={pluginCopy.reload} onPress={() => void wb.reloadSettings()}
            style={{ height: CONTROL.md, borderRadius: RADIUS.control, paddingHorizontal: SPACE.md, justifyContent: "center", backgroundColor: p.ash }}
            hoverStyle={{ backgroundColor: p.ashHover }}>
            <Text style={{ fontSize: TYPE.control, color: p.charcoal }}>{pluginCopy.reload}</Text>
          </View>
        </View>
        <Each of={host.catalog().errors} key={(message) => message}>
          {(message) => <Text style={{ color: p.danger, fontSize: TYPE.control }}>{message()}</Text>}
        </Each>
      </View>
    </Scroll>
  );
}
