import { View } from "nsh";
import { RADIUS, SPACE } from "./theme";
import type { Workbench } from "./workbench";

/** 仅在阅读列下衬底，限制透过正文的图片强度，不改变列宽和滚动测量。 */
export function ReadingSurface(props: { wb: Workbench }) {
  const host = props.wb.plugins;
  const opacity = () => 100 - host.active().transparency;
  return (
    <If when={!!host.backgroundSrc() && opacity() > 10}>
      {() => <View style={{ position: "absolute", pointerEvents: "none", borderRadius: RADIUS.panel,
        top: -SPACE.md, bottom: -SPACE.md, left: -SPACE.md, right: -SPACE.md,
        backgroundColor: host.active().palette.canvas, opacity: 1 - 10 / Math.max(10, opacity()) }} />}
    </If>
  );
}
