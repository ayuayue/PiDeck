import { signal, Text, View } from "nsh";
import { Menu, MenuItem } from "nsh/base";
import { Puzzle } from "nsh-icon-lucide";
import { tr } from "../i18n";
import { Icon } from "../icon";
import { CONTROL, EASE_OUT, LAYOUT, RADIUS, SPACE, TYPE, type Palette } from "../theme";
import { tip } from "../widgets";
import type { Workbench } from "../workbench";
import { type pluginActions, runPluginAction } from "./actions";

type Actions = ReturnType<typeof pluginActions>;

export function pluginActionLabel(action: Actions[number]) {
  return `${action.title} · ${action.pluginName}`;
}

export function PluginActions(props: {
  wb: Workbench;
  p: Palette;
  actions: () => Actions;
  location: "composer" | "message";
  index?: number;
  align?: "start" | "end";
}) {
  const { wb, p } = props;
  const composer = props.location === "composer";
  const size = composer ? CONTROL.sm : SPACE.xl;
  const open = signal(false);
  const title = () => composer ? tr("输入框插件操作") : tr("消息插件操作");
  const trigger = (onPress?: () => void) => (
    <View role="button" accessible focusable onPress={onPress}
      testID={composer ? "plugin-actions-composer" : `plugin-actions-message-${props.index}`}
      accessibilityLabel={composer ? title() : `${title()} ${props.index}`}
      tooltip={tip(p, title())}
      style={{ width: size, height: size, flexShrink: 0, alignItems: "center", justifyContent: "center",
        borderRadius: composer ? RADIUS.control : RADIUS.xs, ...EASE_OUT }}
      hoverStyle={{ backgroundColor: p.ashHover }} focusVisibleStyle={{ backgroundColor: p.ashHover }}
      activeStyle={{ backgroundColor: p.ashActive }}>
      <Icon icon={Puzzle} size={composer ? 15 : TYPE.control} style={{ color: p.graphite }} />
    </View>
  );
  // 与分享操作一致，只为已点开的入口创建原生菜单。
  return (
    <If when={open()} else={() => trigger(() => open.set(true))}>
      {() => (
        <Menu open placement={composer ? "top" : "bottom"} align={props.align ?? "end"}
          trigger={trigger()} onOpenChange={({ open: next }) => open.set(next)}
          popupStyle={{ width: LAYOUT.actionMin, padding: SPACE.xs, backgroundColor: p.paper,
            borderWidth: 1, borderColor: p.hairlineStrong, borderRadius: RADIUS.panel, boxShadow: p.shadowPopover }}>
          <Each of={props.actions()} key={action => action.key}>
            {action => (
              <MenuItem accessibilityLabel={pluginActionLabel(action())} onSelect={() => void runPluginAction(wb, action().key)}
                style={{ minHeight: CONTROL.md, justifyContent: "center", paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control }}
                hoverStyle={{ backgroundColor: p.ashHover }} focusStyle={{ backgroundColor: p.ashHover }}
                activeStyle={{ backgroundColor: p.ashActive }}>
                <Text tooltip={tip(p, pluginActionLabel(action()))}
                  style={{ fontSize: TYPE.control, color: p.charcoal, numberOfLines: 1, textOverflow: "ellipsis" }}>
                  {pluginActionLabel(action())}
                </Text>
              </MenuItem>
            )}
          </Each>
        </Menu>
      )}
    </If>
  );
}
