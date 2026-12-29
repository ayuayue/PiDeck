import { cleanup, Clipboard, Image, openUrl, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Check, Globe, Network, Smartphone } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { privateIPv4, remoteAddress, remoteApi, type RemoteAction, type RemoteMode, type RemoteStatus } from "./remoteApi";
import { remoteCopy as t } from "./remoteCopy";
import { CONTROL, EASE_OUT, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, TYPE, relTime, type Palette } from "./theme";
import { tip } from "./widgets";

const guides = [
  [t.install, "https://tailscale.com/download"],
  [t.login, "https://login.tailscale.com/"],
  [t.https, "https://login.tailscale.com/admin/dns"],
];

function Action(props: {
  p: Palette;
  label: string;
  name?: string;
  tone?: "primary" | "danger";
  selected?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const p = props.p;
  const primary = () => props.tone === "primary";
  const danger = () => props.tone === "danger";
  return (
    <Button
      accessibilityLabel={props.name ?? props.label} disabled={props.disabled} selected={props.selected} onPress={props.onPress}
      style={{ height: CONTROL.md, paddingHorizontal: SPACE.md, flexShrink: 0, justifyContent: "center", alignItems: "center",
        backgroundColor: primary() ? p.brand : p.paper, borderRadius: RADIUS.control, borderCurve: "continuous",
        borderWidth: 1, borderColor: primary() ? p.brand : p.hairlineStrong, ...EASE_OUT }}
      selectedStyle={{ backgroundColor: p.accentSoft, borderColor: p.ink }}
      hoverStyle={{ backgroundColor: primary() ? p.brandHover : danger() ? p.dangerBg : p.ashHover }}
      focusVisibleStyle={{ borderColor: p.inkStrong, borderWidth: 2 }} disabledStyle={{ opacity: 0.45 }}
    >
      <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.control, fontWeight: 500, color: primary() ? p.onBrand : danger() ? p.danger : p.charcoal }}>{props.label}</Text>
    </Button>
  );
}

/** 每次进入分类才读状态。后台轮询不占用操作按钮，也不能用迟到的结果覆盖一次用户操作。 */
export function RemoteSettings(props: { p: Palette; api?: typeof remoteApi }) {
  const p = props.p;
  const request = props.api ?? remoteApi;
  const status = signal<RemoteStatus | null>(null);
  const busy = signal("");
  const failure = signal("");
  const pollFailure = signal("");
  const draft = signal<RemoteMode>("tailscale");
  const address = signal("");
  const copied = signal("");
  const confirm = signal("");
  const now = signal(Date.now());
  const running = () => !!status()?.running;
  const mode = () => running() ? status()!.mode : draft();
  const addresses = () => status()?.addresses.filter(privateIPv4) ?? [];
  const selected = () => addresses().includes(address()) ? address() : "";
  const url = () => remoteAddress(status()?.url);
  const pending = () => status()?.pending;
  const seconds = (end?: number) => Math.max(0, Math.ceil(((end ?? 0) - now()) / 1000));
  const failedQr = signal("");
  const validQr = () => status()?.qr?.startsWith("data:image/png;base64,") && status()?.qr !== failedQr();
  const activeRequest = () => {
    const item = pending();
    return item && seconds(item.expiresAt) ? [item] : [];
  };
  let revision = 0;
  let polling = false;
  let disposed = false;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;

  async function run(action: RemoteAction) {
    const poll = action.op === "status";
    if (disposed || busy() || (poll && polling)) return;
    const current = ++revision;
    if (poll) polling = true;
    else {
      busy.set(action.op);
      failure.set("");
      copied.set("");
    }
    try {
      const next = await request(action);
      if (disposed || current !== revision) return;
      if (next.running) draft.set(next.mode);
      if (!next.addresses.includes(address())) address.set("");
      if (!next.devices.some(device => device.id === confirm())) confirm.set("");
      now.set(Date.now());
      pollFailure.set("");
      status.set(next);
    } catch (error) {
      if (disposed || current !== revision) return;
      (poll ? pollFailure : failure).set(error instanceof Error ? error.message : String(error));
    } finally {
      if (poll) polling = false;
      else if (!disposed) busy.set("");
    }
  }

  void run({ op: "status" });
  const timer = setInterval(() => {
    now.set(Date.now());
    void run({ op: "status" });
  }, 1000);
  cleanup(() => {
    disposed = true;
    clearInterval(timer);
    if (copyTimer !== undefined) clearTimeout(copyTimer);
  });

  function toggle() {
    if (running()) return void run({ op: "stop" });
    if (mode() === "tailscale") return void run({ op: "start", mode: "tailscale" });
    const addr = selected();
    if (addr) void run({ op: "start", mode: "lan", address: addr });
  }

  async function copy() {
    const value = url();
    if (!running() || !value) return;
    failure.set("");
    try {
      const result = await Clipboard.writeText(value);
      if (disposed) return;
      if (result === "failed") throw new Error(t.copyFailed);
      copied.set(value);
      if (copyTimer !== undefined) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => copied.set(""), 1800);
    } catch {
      if (!disposed) failure.set(t.copyFailed);
    }
  }

  async function guide(link: string) {
    failure.set("");
    try {
      if ((await openUrl(link)).opened) return;
    } catch { /* 保留可手动访问的官方地址。 */ }
    if (!disposed) failure.set(t.openFailed + link);
  }

  function decide(id: string, allow: boolean, readOnly: boolean) {
    const item = pending();
    if (running() && item?.id === id && item.expiresAt > Date.now()) void run({ op: "decide", id, allow, readOnly });
  }

  const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
  const title = { color: p.inkStrong, fontFamily: FONT_SANS, fontWeight: 600, fontSize: TYPE.control, lineHeight: 18 } as const;
  const text = { color: p.graphite, fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18 };
  const card = { padding: SPACE.lg, gap: GAP.group, borderRadius: RADIUS.panel, borderCurve: "continuous",
    borderWidth: 1, borderColor: p.hairline, backgroundColor: p.paper } as const;
  const number = { color: p.inkStrong, fontFamily: FONT_MONO, fontSize: TYPE.heading, fontWeight: 600, letterSpacing: 2 } as const;
  const modes: RemoteMode[] = ["tailscale", "lan"];
  const feedback = () => failure() || pollFailure() || status()?.issue;

  return (
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View style={{ paddingHorizontal: SPACE.panel, paddingTop: SPACE.lg, paddingBottom: SPACE.xl, gap: GAP.block }}>
        <If when={status() === null}>
          <View style={row}>
            <Text style={title}>{pollFailure() ? t.failed : t.loading}</Text>
            <If when={!!pollFailure()}><Action p={p} label={t.retry} onPress={() => void run({ op: "status" })} /></If>
          </View>
        </If>
        <If when={status() !== null}>
          <View style={{ ...row, gap: GAP.group }}>
            <If when={!running()}>
              {modes.map(option => (
                <Button selected={mode() === option} accessibilityLabel={t.mode[option]} disabled={!!busy()}
                  onPress={() => { draft.set(option); failure.set(""); }}
                  style={{ ...row, flex: 1, padding: SPACE.md, borderColor: p.hairlineStrong, borderWidth: 1, borderRadius: RADIUS.panel, backgroundColor: p.paper }}
                  selectedStyle={{ borderColor: p.accentBorder, backgroundColor: p.accentSoft }}
                  hoverStyle={{ borderColor: p.ink }} focusVisibleStyle={{ borderWidth: 2, borderColor: p.inkStrong }}>
                  <Icon icon={option === "lan" ? Network : Globe} size={TYPE.title} style={{ color: p.graphite }} />
                  <View style={{ flex: 1, gap: GAP.tight }}>
                    <Text style={title}>{t.mode[option]}</Text>
                    <Text style={text}>{option === "lan" ? t.manual : t.recommended}</Text>
                  </View>
                  <If when={mode() === option}><Icon icon={Check} size={TYPE.title} style={{ color: p.brand }} /></If>
                </Button>
              ))}
            </If>
            <If when={running()}>
              <Text style={title}>{t.mode[mode()]}</Text>
              <View style={{ flex: 1 }} />
            </If>
            <Text style={{ ...text, color: running() ? p.success : p.graphite }}>{running() ? t.enabled : t.disabled}</Text>
            <Action p={p} label={busy() === "start" ? t.starting : busy() === "stop" ? t.stopping : running() ? t.stop : t.start}
              tone={running() ? "danger" : "primary"} disabled={!!busy() || (!running() && mode() === "lan" && !selected())} onPress={toggle} />
          </View>
        </If>
        <If when={!!feedback()}><Text style={{ ...text, color: p.danger }}>{feedback() ?? ""}</Text></If>
        <If when={!!status() && mode() === "tailscale" && !running()}>
          <View style={card}>
            <View style={{ gap: GAP.tight }}>
              <Text style={{ ...text, color: p.charcoal }}>{t.setup}</Text>
              <Text style={text}>{t.privacy}</Text>
            </View>
            <View style={row}>
              {guides.map(([label, link]) => <Action p={p} label={label} onPress={() => void guide(link)} />)}
              <View style={{ flex: 1 }} />
              <Action p={p} label={busy() === "diagnose" ? t.diagnosing : t.diagnose} disabled={!!busy()} onPress={() => void run({ op: "diagnose" })} />
            </View>
            <If when={!!status()?.diagnostic}><Text style={{ ...text, color: p.charcoal }}>{status()?.diagnostic ?? ""}</Text></If>
          </View>
        </If>
        <If when={mode() === "lan"}>
          <View style={{ ...card, backgroundColor: p.warningBg, borderColor: p.warningBorder }}>
            <Text style={{ ...text, color: p.warning }}>{t.lanWarning}</Text>
            <If when={!running()}>
              <View style={{ ...row, flexWrap: "wrap" }}>
                <Text style={title}>{addresses().length ? t.address : t.noAddress}</Text>
                <Each of={addresses()} key={ip => ip}>
                  {ip => <Action p={p} label={ip()} selected={selected() === ip()} disabled={!!busy()} onPress={() => address.set(ip())} />}
                </Each>
              </View>
            </If>
          </View>
        </If>
        <If when={running()}>
          <Each of={activeRequest()} key={item => item.id}>
            {item => {
              const id = item().id;
              return (
                <View style={{ ...card, borderColor: p.brandBorder }}>
                  <View style={row}>
                    <Text style={title}>{t.check}</Text>
                    <Text style={{ ...text, flex: 1, minWidth: 0, numberOfLines: 1 }} tooltip={tip(p, item().name)}>{item().name}</Text>
                    <Text style={text}>{t.expires(seconds(item().expiresAt))}</Text>
                  </View>
                  <View style={row}>
                    <Text style={{ ...number, flex: 1 }}>{item().number}</Text>
                    <Action p={p} label={t.deny} tone="danger" disabled={!!busy()} onPress={() => decide(id, false, false)} />
                    <Action p={p} label={t.view} disabled={!!busy()} onPress={() => decide(id, true, true)} />
                    <Action p={p} label={t.allow} tone="primary" disabled={!!busy()} onPress={() => decide(id, true, false)} />
                  </View>
                  <View style={{ gap: GAP.tight }}>
                    <Text style={text}>{t.verify}</Text>
                    <Text style={{ ...text, color: p.charcoal }}>{t.permissions}</Text>
                  </View>
                </View>
              );
            }}
          </Each>
          <If when={!activeRequest().length}>
          <View style={card}>
            <View style={row}>
              <Text style={title}>{t.pair}</Text>
              <Text style={{ ...text, fontFamily: FONT_MONO, flex: 1, minWidth: 0 }}>{url()}</Text>
              <Action p={p} label={copied() && copied() === url() ? t.copied : t.copy} disabled={!url()} onPress={() => void copy()} />
            </View>
            <View style={{ ...row, gap: GAP.block }}>
              <If when={!!seconds(status()?.expiresAt) && validQr()}>
                <Image src={status()?.qr} accessibilityLabel={t.qr} onError={() => failedQr.set(status()?.qr ?? "")}
                  style={{ width: 148, height: 148, objectFit: "contain", flexShrink: 0 }} />
              </If>
              <View style={{ flex: 1, minWidth: 0, alignItems: "flex-start", gap: GAP.group }}>
                <Text style={text}>{seconds(status()?.expiresAt) && status()?.code ? validQr() ? t.scan : t.enter : t.expired}</Text>
                <View style={row}>
                  <If when={!!seconds(status()?.expiresAt) && !!status()?.code}>
                    <Text style={number}>{status()?.code ?? ""}</Text>
                    <Text style={text}>{t.expires(seconds(status()?.expiresAt))}</Text>
                  </If>
                  <Action p={p} label={t.refresh} disabled={!!busy()} onPress={() => void run({ op: "refresh" })} />
                </View>
              </View>
            </View>
          </View>
          </If>
        </If>
        <If when={!!status()}>
          <View style={{ gap: GAP.related }}>
            <Text style={title}>{t.devices}</Text>
            <Text style={text}>{mode() === "lan" ? t.temporary : t.remembered}</Text>
            <View style={{ ...card, paddingVertical: 0, gap: 0 }}>
              <If when={!status()?.devices.length}><Text style={{ ...text, paddingVertical: SPACE.md }}>{t.empty}</Text></If>
              <Each of={status()?.devices ?? []} key={device => device.id}>
                {(device, index) => (
                  <View style={{ ...row, paddingVertical: SPACE.md, borderTopWidth: index() ? 1 : 0, borderTopColor: p.hairline }}>
                    <Icon icon={Smartphone} size={TYPE.title} style={{ color: p.graphite }} />
                    <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                      <Text style={{ ...title, numberOfLines: 1 }} tooltip={tip(p, device().name)}>{device().name}</Text>
                      <Text style={text}>{[t.mode[device().mode], device().readOnly ? t.view : t.control, t.lastSeen(relTime(device().lastSeen, now()))].join(" · ")}</Text>
                    </View>
                    <Text style={{ ...text, color: device().online ? p.success : p.graphite }}>{device().online ? t.online : t.offline}</Text>
                    <If when={confirm() === device().id}>
                      <Action p={p} label={t.cancel} onPress={() => confirm.set("")} />
                    </If>
                    <Action p={p} label={confirm() === device().id ? t.confirm : t.revoke} tone="danger" disabled={!!busy()}
                      name={`${confirm() === device().id ? t.confirm : t.revoke} ${device().name}`}
                      onPress={() => {
                        const id = device().id;
                        if (confirm() !== id) confirm.set(id);
                        else void run({ op: "revoke", id });
                      }} />
                  </View>
                )}
              </Each>
            </View>
          </View>
        </If>
      </View>
    </Scroll>
  );
}
