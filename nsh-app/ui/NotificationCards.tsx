import { tr } from "./i18n";
import { cleanup, Clipboard, Overlay, signal, Text, View } from "nsh";
import { Toast } from "nsh/base";
import { Check, CircleAlert, CircleCheck, Copy, Info, MessageCircleQuestion, X } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { CONTROL, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import type { ToastItem } from "./notifications";
import type { Workbench } from "./workbench";
import { IconButton } from "./widgets";

export const CARD_WIDTH = 360;
export const CARD_HEIGHT = 88;
const copy = { copy: "复制通知", copied: "已复制", failed: "复制失败，点击重试", close: "关闭通知", open: "返回对话" };

/** 桌面和工作台共用卡片。复制和关闭是独立的点击区，不触发会话切换。 */
export function NotificationCard(props: { wb: Workbench; p: Palette; item: ToastItem; desktop?: boolean; activate: () => void }) {
  const { wb, p, item } = props;
  const center = wb.notifications;
  const dismiss = () => center.dismiss(item.id);
  const failed = item.tone === "danger";
  const success = item.tone === "success";
  const color = failed ? p.danger : success ? p.success : item.pending ? p.brand : p.info;
  const icon = failed ? CircleAlert : success ? CircleCheck : item.pending ? MessageCircleQuestion : Info;
  const title = () => item.name && item.name !== item.text ? `${item.title} · ${item.name}` : item.title;
  const copyState = signal<"copy" | "copied" | "failed">("copy");
  async function copyMessage() {
    const status = await Clipboard.writeText(item.text).catch(() => "failed");
    copyState.set(status === "failed" ? "failed" : "copied");
  }
  let hovering = false;
  let focused = false;
  const schedule = () => hovering || focused ? center.pause(item.id) : center.resume(item);
  cleanup(() => { if (hovering || focused) center.resume(item); });
  return (
    <Toast role={failed || item.pending ? "alert" : "status"} accessibilityLabel={`${title()}，${item.text}`}
      swipeDirection={null} onDismissRequest={dismiss}
      style={{ width: CARD_WIDTH, backgroundColor: p.paper, borderRadius: RADIUS.panel, borderCurve: "continuous",
        borderWidth: 1, borderColor: p.hairlineStrong, boxShadow: props.desktop ? undefined : p.shadowPopover }}>
      <View testID={props.desktop ? "desktop-notification" : "app-notification"}
        onMouseEnter={() => { hovering = true; schedule(); }} onMouseLeave={() => { hovering = false; schedule(); }}
        onFocusIn={() => { focused = true; schedule(); }} onFocusOut={() => { focused = false; schedule(); }}
        style={{ flexDirection: "row", alignItems: "flex-start", padding: SPACE.sm, gap: GAP.tight,
          height: props.desktop ? CARD_HEIGHT - 2 : undefined }}>
        <View role={item.target ? "button" : undefined} accessible={!!item.target} focusable={!!item.target}
          accessibilityLabel={item.target ? `${tr(copy.open)} ${item.name || item.title}` : undefined}
          onPress={item.target ? props.activate : undefined}
          style={{ flex: 1, minWidth: 0, flexDirection: "row", gap: GAP.related, padding: SPACE.xs,
            borderRadius: RADIUS.control, cursor: item.target ? "pointer" : "default" }}
          hoverStyle={item.target ? { backgroundColor: p.ash } : undefined} focusVisibleStyle={{ backgroundColor: p.ashHover }}>
          <View style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}>
            <Icon icon={icon} size={17} style={{ color }} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
            <Text style={{ fontSize: TYPE.control, fontFamily: FONT_SANS, lineHeight: 20, fontWeight: 600, color: p.ink, numberOfLines: 1 }}>{title()}</Text>
            <Text style={{ fontSize: TYPE.control, fontFamily: FONT_SANS, lineHeight: 18, color: p.slate, numberOfLines: props.desktop ? 2 : 3 }}>
              {item.text}
            </Text>
          </View>
        </View>
        <View style={{ alignItems: "center", gap: GAP.tight }}>
          <View style={{ flexDirection: "row", gap: GAP.tight }}>
            <View role="button" focusable accessible accessibilityLabel={tr(copy[copyState()])} onPress={() => void copyMessage()}
              style={{ width: CONTROL.sm, height: CONTROL.sm, alignItems: "center", justifyContent: "center", borderRadius: RADIUS.control, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: p.ashHover }} focusVisibleStyle={{ backgroundColor: p.ashHover }}>
              <Icon icon={copyState() === "copied" ? Check : Copy} size={15} style={{ color: copyState() === "copied" ? p.success : p.graphite }} />
            </View>
            <IconButton p={p} icon={X} onPress={dismiss} accessibilityLabel={tr(copy.close)} />
          </View>
          <If when={copyState() !== "copy"}>
            {() => <Text style={{ fontSize: TYPE.micro, color: copyState() === "failed" ? p.danger : p.success }}>{copyState() === "failed" ? tr("复制失败") : tr(copy.copied)}</Text>}
          </If>
        </View>
      </View>
    </Toast>
  );
}

export function NotificationCards(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  return (
    <If when={wb.notifications.items().length > 0}>
      {() => (
        <Overlay style={{ top: 42 + SPACE.md, right: SPACE.lg, width: CARD_WIDTH }}>
          <View style={{ gap: GAP.related }}>
            <Each of={wb.notifications.items()} key={item => item.id}>
              {item => <NotificationCard wb={wb} p={p} item={item()} activate={() => {
                const current = item();
                wb.notifications.dismiss(current.id);
                if (current.target) void wb.openNotification(current.target);
              }} />}
            </Each>
          </View>
        </Overlay>
      )}
    </If>
  );
}
