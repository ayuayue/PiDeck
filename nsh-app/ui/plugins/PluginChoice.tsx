import { Text, View } from "nsh";
import { tr } from "../i18n";
import { Toggle } from "../SettingsToggle";
import { CONTROL, GAP, RADIUS, SPACE, TYPE, type Palette } from "../theme";
import type { PluginSetting } from "./contributions";

export function PluginChoice(props: {
  p: Palette;
  item: PluginSetting;
  value: () => string | boolean;
  update: (id: string, next: string | boolean) => void;
  disabled?: boolean;
}) {
  const { item, p, value, update } = props;
  if (item.type === "toggle") return <View style={{ minHeight: CONTROL.md, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
    <Text style={{ flex: 1, fontSize: TYPE.caption, color: p.ink }}>{item.label}</Text>
    <Toggle p={p} checked={value() === true} label={item.label}
      onChange={checked => update(item.id, checked)} disabled={props.disabled} />
  </View>;
  return <View style={{ gap: GAP.tight }}>
    <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{item.label}</Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.tight }}>{(item.options ?? []).map(option => <View role="button" accessible focusable accessibilityLabel={tr("%{field}：%{value}", { field: item.label, value: option })}
      accessibilityState={{ selected: value() === option }} onPress={() => { if (!props.disabled) update(item.id, option); }}
      style={{ minHeight: CONTROL.md, maxWidth: "100%", paddingHorizontal: SPACE.md, justifyContent: "center", borderRadius: RADIUS.control, borderWidth: 1,
        borderColor: value() === option ? p.brandBorder : p.hairlineStrong, backgroundColor: value() === option ? p.brandSoft : p.paper }}>
      <Text style={{ color: p.ink, fontSize: TYPE.caption }}>{option}</Text>
    </View>)}</View>
  </View>;
}
