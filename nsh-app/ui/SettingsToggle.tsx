import { tr } from './i18n';
import { Switch } from "nsh/base";
import { EASE_OUT, type Palette } from "./theme";

export function Toggle(props: { p: Palette; checked: boolean; onChange: (next: boolean) => void; disabled?: boolean; label?: string }) {
  const p = props.p;
  const trackHeight = 20;
  const thumbSize = 16;
  return (
    <Switch
      checked={props.checked}
      disabled={props.disabled}
      accessibilityLabel={props.label ? tr(props.label) : (props.checked ? tr("已开启") : tr("已关闭"))}
      onChange={({ checked }) => {
        if (!props.disabled) props.onChange(checked);
      }}
      style={{
        width: 36,
        height: trackHeight,
        borderRadius: 999,
        padding: (trackHeight - thumbSize) / 2,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "flex-start",
        backgroundColor: props.checked ? p.brand : p.ashActive,
        opacity: props.disabled ? 0.45 : 1,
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
