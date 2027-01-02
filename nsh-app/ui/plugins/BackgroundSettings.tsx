import { Image, Text, View } from "nsh";
import { Slider } from "nsh/base";
import { FileDialog } from "nsh/desktop";
import { ImagePlus } from "nsh-icon-lucide";
import { tr } from "../i18n";
import { Btn } from "../SettingsControls";
import { CONTROL, GAP, RADIUS, SPACE, TABULAR_NUMS, TYPE, type Palette } from "../theme";
import type { Workbench } from "../workbench";
import { TRANSPARENCY_PLUGIN } from "./registry";

export function BackgroundSettings(props: { wb: Workbench; p: Palette }) {
  const { p } = props;
  const host = props.wb.plugins;
  const path = () => host.active().backgroundPath;
  const transparency = () => host.active().transparency;
  const display = () => 100 - transparency();
  const pick = async () => {
    try {
      const selected = await FileDialog.openFile({
        title: tr("选择背景图片"),
        filters: [{ name: tr("图片"), extensions: ["png", "jpg", "jpeg", "webp"] }],
      });
      if (selected) await host.selectBackground(selected);
    } catch {
      host.backgroundError.set(true);
    }
  };

  return (
    <View style={{ gap: GAP.related }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
        <If when={!!host.backgroundSrc()}>
          {() => (
            <View style={{ width: SPACE.empty, height: CONTROL.md, borderRadius: RADIUS.xs, overflow: "hidden", backgroundColor: p.canvas }}>
              <Image src={host.backgroundSrc()} fadeDuration={0} style={{ width: "100%", height: "100%", objectFit: "cover", opacity: display() / 100 }} />
            </View>
          )}
        </If>
        <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
          <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.charcoal }}>{tr("会话背景")}</Text>
          <Text style={{ fontSize: TYPE.caption, color: p.graphite, numberOfLines: 1 }}>
            {host.backgroundLoading() ? tr("正在读取背景图片…") : path().split(/[\\/]/).pop() || "PNG, JPEG, WebP · ≤ 20 MiB"}
          </Text>
        </View>
        <Btn p={p} small icon={ImagePlus} label={path() ? "更换图片" : "选择背景图片"} disabled={host.backgroundLoading()} onPress={() => void pick()} />
        <If when={!!path()}>
          {() => <Btn p={p} small tone="ghost" label="移除背景" onPress={host.removeBackground} />}
        </If>
      </View>
      <If when={host.backgroundError()}>
        {() => <Text style={{ fontSize: TYPE.caption, color: p.danger }}>{tr("无法加载背景，请重新选择本地图片。")}</Text>}
      </If>
      <If when={!!path()}>
        {() => (
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.group }}>
            <Text style={{ fontSize: TYPE.caption, color: p.slate }}>{tr("图片显示程度")}</Text>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Slider accessibilityLabel={tr("图片显示程度")} min={0} max={100} step={1} value={display()}
                onChange={({ value }) => host.configure(TRANSPARENCY_PLUGIN, true, String(100 - (typeof value === "number" ? value : value[0])))}
                style={{ width: "100%" }} trackStyle={{ height: CONTROL.sm, justifyContent: "center" }}
                indicatorStyle={{ height: SPACE.xs, backgroundColor: p.hairlineBold }} rangeStyle={{ backgroundColor: p.brand }}
                thumbStyle={{ width: SPACE.lg, height: SPACE.lg, borderRadius: RADIUS.pill, borderWidth: 2, borderColor: p.brand, backgroundColor: p.paper }} />
            </View>
            <Text style={{ width: SPACE.empty, textAlign: "right", fontSize: TYPE.caption, fontVariant: TABULAR_NUMS, color: p.charcoal }}>{display()}%</Text>
          </View>
        )}
      </If>
    </View>
  );
}
