import { tr } from './i18n';
import { computed, Scroll, signal, Text, View } from "nsh";
import { Popover } from "nsh/base";
import { Check, ChevronDown, Settings } from "nsh-icon-lucide";
import { ProviderBadge, providerMark } from "./ComposerPickers";
import { Icon } from "./icon";
import { GAP, CONTROL, EASE_OUT, FONT_SANS, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { tip } from "./widgets";
import { supportsChatAcpProtocol } from "./api";
import type { Workbench } from "./workbench";

const copy = {
  get label() { return tr('选择本次会话后端'); },
  get heading() { return tr('仅用于本次会话'); },
  get default() { return tr('默认'); },
  get configure() { return tr('添加或启用 ACP 工具'); },
  get enable() { return tr('在设置中启用 ACP'); },
  get manage() { return tr('管理 ACP 工具'); },
};

// 工具可以改名；预设优先于显示名，旧归档缺少配置时再看工具 ID 和 provider。
export function acpProvider(toolId: string, name: string, presetId?: string | null) {
  for (const key of [presetId, toolId.replace(/^(?:local-)?acp-/, ""), name]) {
    if (key && providerMark(key, key).logo) return key;
  }
  return "acp";
}

export function AcpToolLogo(props: { wb: Workbench; toolId?: string; provider?: string }) {
  const brand = computed(() => {
    const tool = props.wb.settings()?.acp.tools.find((item) => item.id === props.toolId);
    return acpProvider(props.toolId ?? "", tool?.name || props.provider || "", tool?.presetId);
  });
  return <ProviderBadge provider={brand()} modelId={brand()} size={TYPE.title} />;
}

/** 首发前可直接选任意已启用的标准 ACP 工具，不必先把它设为默认。 */
export function BackendPicker(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const open = signal(false);
  const enabled = () => wb.settings()?.settings.acpEnabled;
  const choices = computed(() => [
    { id: "", name: "pi", provider: "pi" },
    ...(enabled() ? wb.settings()?.acp.tools.filter((tool) => tool.enabled && supportsChatAcpProtocol(tool.protocol)) ?? [] : [])
      .map((tool) => ({ id: tool.id, name: `ACP · ${tool.name}`, provider: acpProvider(tool.id, tool.name, tool.presetId) })),
  ]);
  const selected = computed(() => choices().find((choice) => choice.id === wb.draftToolId()));
  const configure = () => !enabled() ? copy.enable : choices().length === 1 ? copy.configure : copy.manage;
  const row = {
    flexDirection: "row", alignItems: "center", gap: GAP.related, height: CONTROL.md,
    paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control, ...EASE_OUT,
  } as const;
  return (
    <Popover open={open()} placement="top" align="start" offset={SPACE.sm} margin={SPACE.md}
      closeOnEscape closeOnPressOutside onOpenChange={({ open: next }) => open.set(next)}
      popupStyle={{ width: 260, backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairlineStrong,
        borderRadius: RADIUS.panel, borderCurve: "continuous", boxShadow: p.shadowPopover }}
      trigger={
        <View role="button" accessible accessibilityLabel={copy.label} tooltip={tip(p, `${copy.label} · ${selected()?.name ?? "ACP"}`)}
          style={{ ...row, height: CONTROL.sm, gap: GAP.tight, backgroundColor: open() ? p.ashActive : p.ash }}
          hoverStyle={{ backgroundColor: p.ashHover }}>
          <ProviderBadge provider={selected()?.provider ?? "acp"} modelId={selected()?.provider} size={TYPE.title} />
          <Text style={{ fontSize: TYPE.caption, fontFamily: FONT_SANS, fontWeight: 600, color: p.ink }}>{wb.usesAcp() ? "ACP" : "pi"}</Text>
          <Icon icon={ChevronDown} size={TYPE.micro} style={{ color: p.graphite }} />
        </View>
      }>
      <If when={open()}>
        {() => (
          <View style={{ padding: SPACE.xs, gap: GAP.tight }}>
            <Text style={{ padding: SPACE.sm, fontSize: TYPE.caption, color: p.graphite }}>{copy.heading}</Text>
            <Scroll style={{ maxHeight: CONTROL.md * 6 }}>
              <Each of={choices()} key={(item) => `backend:${item.id}`}>
                {(item) => (
                  <View role="button" accessible accessibilityLabel={item().name} tooltip={tip(p, item().name)}
                    onPress={() => { open.set(false); wb.chooseBackend(item().id); }}
                    style={{ ...row, backgroundColor: wb.draftToolId() === item().id ? p.ash : "transparent" }}
                    hoverStyle={{ backgroundColor: p.ashHover }}>
                    <ProviderBadge provider={item().provider} modelId={item().provider} size={TYPE.title} />
                    <Text style={{ flex: 1, minWidth: 0, numberOfLines: 1, fontSize: TYPE.control, color: p.ink }}>{item().name}</Text>
                    <If when={wb.defaultToolId() === item().id}>
                      <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{copy.default}</Text>
                    </If>
                    <If when={wb.draftToolId() === item().id}>
                      <Icon icon={Check} size={TYPE.body} style={{ color: p.ink }} />
                    </If>
                  </View>
                )}
              </Each>
            </Scroll>
            <View style={{ height: 1, backgroundColor: p.hairline }} />
            <View role="button" accessible accessibilityLabel={configure()} style={row} hoverStyle={{ backgroundColor: p.ashHover }}
              onPress={() => { open.set(false); wb.openSettings(enabled() ? "acp" : "general"); }}>
              <Icon icon={Settings} size={TYPE.body} style={{ color: p.graphite }} />
              <Text style={{ fontSize: TYPE.control, color: p.slate }}>{configure()}</Text>
            </View>
          </View>
        )}
      </If>
    </Popover>
  );
}
