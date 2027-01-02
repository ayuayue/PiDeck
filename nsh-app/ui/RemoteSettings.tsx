import { tr } from './i18n';
import { cleanup, Clipboard, Image, openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, Input, Switch } from "nsh/base";
import { Check, Globe, Network, Smartphone } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { androidReleaseFeeds, PUBLIC_RELEASE_SOURCES, tryUpdateFeeds, UPDATE_SOURCE_NAMES, type PublicReleaseSource } from "./updateSources";
import { privateIPv4, REMOTE_GRANTS, remoteAddress, remoteApi, type RemoteAction, type RemoteDevice, type RemoteGrants, type RemoteMode, type RemoteStatus, type AndroidReleaseLink } from "./remoteApi";
import { remoteCopy as t } from "./remoteCopy";
import { CONTROL, EASE_OUT, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, TYPE, formatClock, relTime, type Palette } from "./theme";
import { tip } from "./widgets";

const guides = [
  [t.install, "https://tailscale.com/download"],
  [t.login, "https://login.tailscale.com/"],
  [t.https, "https://login.tailscale.com/admin/dns"],
] as const;

function Action(props: {
  p: Palette;
  label: string;
  name?: string;
  guide?: boolean;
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
      style={{ height: CONTROL.md, minWidth: props.guide ? CONTROL.md * 4 : 0, paddingHorizontal: SPACE.md, flexShrink: 0, justifyContent: "center", alignItems: "center",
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

const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;

function AndroidDownload(props: { p: Palette; api: typeof remoteApi; close: () => void }) {
  const { p, api } = props;
  const source = signal<PublicReleaseSource | null>(null);
  const link = signal<AndroidReleaseLink | null>(null);
  const checking = signal(true);
  const cnbEnabled = signal(false);
  const error = signal("");
  const text = { fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18, color: p.graphite };
  let disposed = false;
  cleanup(() => { disposed = true; });

  async function prepare(choice?: PublicReleaseSource) {
    checking.set(true);
    error.set("");
    link.set(null);
    try {
      const prefs = await api.updaterStatus();
      if (disposed) return;
      // 手机网络可能与电脑不同。手选只检查该源，不改动桌面更新或正在下载的包。
      const feeds = androidReleaseFeeds(choice ? { ...prefs, autoFallback: false } : prefs, choice);
      cnbEnabled.set(!!prefs.cnbRepo);
      const { result } = await tryUpdateFeeds(feeds, async feed => {
        if (disposed) throw new Error("AbortError");
        source.set(feed.source);
        const value = await api.androidDownload(feed.source);
        if (value.url !== feed.url || !value.qr?.startsWith("data:image/png;base64,")) throw new Error(tr("下载地址无效"));
        return value;
      });
      if (!disposed) link.set(result);
    } catch (e) {
      if (!disposed) error.set(e instanceof Error ? e.message : String(e));
    } finally {
      if (!disposed) checking.set(false);
    }
  }
  void prepare();
  return (
    <View style={{ ...row, gap: GAP.block, padding: SPACE.lg, backgroundColor: p.paper, borderColor: p.hairline,
      borderWidth: 1, borderRadius: RADIUS.panel }}>
      <If when={!!link()}>
        <Image src={link()?.qr} accessibilityLabel={tr("安卓下载二维码")}
          onError={() => { link.set(null); error.set(tr("二维码加载失败")); }}
          style={{ width: 176, height: 176, objectFit: "contain", flexShrink: 0 }} />
      </If>
      <View style={{ flex: 1, minWidth: 0, gap: GAP.group }}>
        <View style={{ gap: GAP.tight }}>
          <Text style={{ ...text, color: p.inkStrong, fontWeight: 600, fontSize: TYPE.body }}>PiDeck Remote · Android 11+</Text>
          <Text style={text}>{tr("用手机相机扫描下载码。安装后回到这里继续连接，用 PiDeck Remote 扫描配对码。")}</Text>
        </View>
        <View style={{ ...row, flexWrap: "wrap" }}>
          {PUBLIC_RELEASE_SOURCES.map(id => (
            <Action p={p} label={UPDATE_SOURCE_NAMES[id]} name={tr("选择下载源 %{source}", { source: UPDATE_SOURCE_NAMES[id] })}
              selected={source() === id} disabled={checking() || (id === "cnb" && !cnbEnabled())} onPress={() => void prepare(id)} />
          ))}
          <If when={!!link()}><Action p={p} label={tr("已安装，继续连接")} tone="primary" onPress={props.close} /></If>
        </View>
        <If when={!checking() && !cnbEnabled()}><Text style={text}>{tr("在「软件更新 → 配置更新源」填写 CNB 仓库后可选。")}</Text></If>
        <If when={!!link() && !!source()}><Text style={{ ...text, color: p.success }}>{tr("当前下载源：%{source}", { source: UPDATE_SOURCE_NAMES[source()!] })}</Text></If>
        <If when={checking()}><Text style={text}>{tr("正在检测下载源…")}</Text></If>
        <If when={!!link()}><Text style={{ ...text, fontFamily: FONT_MONO, numberOfLines: 1 }} tooltip={tip(p, link()?.url ?? "")}>{link()?.url ?? ""}</Text></If>
        <If when={!!error()}>
          <View style={row}>
            <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
              <Text style={{ ...text, color: p.danger }}>{tr("未找到可用的安装包，请换源或稍后重试。")}</Text>
              <Text style={text}>{error()}</Text>
            </View>
            <Action p={p} label={tr(t.retry)} onPress={() => void prepare()} />
          </View>
        </If>
      </View>
    </View>
  );
}

/** 仅保留明确授予的权限。只读设备即使带有旧值也不能恢复授权。 */
function deviceGrants(readOnly: boolean, source: Partial<RemoteGrants>): RemoteGrants {
  return {
    upload: !readOnly && source.upload === true,
    edit: !readOnly && source.edit === true,
    gitWrite: !readOnly && source.gitWrite === true,
    gitSync: !readOnly && source.gitSync === true,
    terminal: !readOnly && source.terminal === true,
  };
}

function deviceDetails(device: RemoteDevice, now: number) {
  const details = [tr(t.mode[device.mode]), device.readOnly ? tr(t.view) : tr(t.chat)];
  const grants = deviceGrants(device.readOnly, device);
  for (const key of REMOTE_GRANTS) if (grants[key]) details.push(tr(t[key]));
  details.push(tr("最近活动 %{time}", { time: relTime(device.lastSeen, now) }));
  if (device.expiresAt) {
    const date = new Date(device.expiresAt);
    details.push(tr("授权至 %{month} 月 %{day} 日 %{clock}", { month: date.getMonth() + 1, day: date.getDate(), clock: formatClock(device.expiresAt) }));
  }
  return details.join(" · ");
}

/** 只在打开编辑器时读取设备快照，轮询继续更新列表而不覆盖正在编辑的授权。 */
function DeviceEditor(props: {
  p: Palette;
  device: RemoteDevice;
  busy: string;
  failure: string;
  cancel: () => void;
  save: (update: Extract<RemoteAction, { op: "update" }>) => void;
}) {
  const { p, device } = props;
  const note = signal(device.note ?? "");
  const readOnly = signal(device.readOnly);
  const initial = deviceGrants(device.readOnly, device);
  const grants = signal(initial);
  const review = signal(false);
  const invalid = () => Array.from(note().trim()).length > 64 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(note());
  const blocked = () => readOnly() || !!props.busy;
  const text = { fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18, color: p.graphite };
  const risks = () => REMOTE_GRANTS.map(key => key !== "terminal" && grants()[key] ? tr(t.risks[key]) : "").join(" ");

  function setAccess(viewOnly: boolean) {
    review.set(false);
    readOnly.set(viewOnly);
    if (viewOnly) grants.set(deviceGrants(true, grants()));
  }

  function save() {
    if (invalid() || props.busy) return;
    if (!review()) return review.set(true);
    props.save({ op: "update", id: device.id, note: note().trim(), readOnly: readOnly(), ...deviceGrants(readOnly(), grants()) });
  }

  return (
    <View style={{ gap: GAP.related }}>
      <View style={row}>
        <Text style={{ ...text, color: p.charcoal }}>{tr(t.note)}</Text>
        <Input accessibilityLabel={tr(t.note)} placeholder={tr(t.noteHint)} value={note()} readonly={!!props.busy}
          onChange={({ value }) => { review.set(false); note.set(value); }}
          style={{ flex: 1, minWidth: 0, height: CONTROL.md, paddingHorizontal: SPACE.sm, fontFamily: FONT_SANS, fontSize: TYPE.control,
            color: p.charcoal, backgroundColor: p.canvas, caretColor: p.ink, placeholderColor: p.graphite,
            borderColor: invalid() ? p.danger : p.hairlineStrong, borderWidth: 1, borderRadius: RADIUS.control }} />
        <Action p={p} label={tr(t.readOnly)} selected={readOnly()} disabled={!!props.busy} onPress={() => setAccess(true)} />
        <Action p={p} label={tr(t.chat)} selected={!readOnly()} disabled={!!props.busy} onPress={() => setAccess(false)} />
      </View>
      <If when={invalid()}><Text style={{ ...text, color: p.danger }}>{tr(t.noteError)}</Text></If>
      <Text style={{ ...text, color: readOnly() ? p.graphite : p.warning }}>{readOnly() ? tr(t.viewHint) : tr(t.risk)}</Text>
      <View style={{ ...row, columnGap: GAP.block, rowGap: GAP.tight, flexWrap: "wrap" }}>
        {REMOTE_GRANTS.map(key => (
          <Switch accessibilityLabel={tr(t[key])} checked={grants()[key]} disabled={blocked()}
            onChange={({ checked }) => {
              if (blocked()) return;
              review.set(false);
              grants.set({ ...grants(), [key]: checked });
            }}
            style={{ ...row, flexShrink: 0, height: CONTROL.md, borderRadius: RADIUS.control }}
            disabledStyle={{ opacity: 0.5 }} focusVisibleStyle={{ borderColor: p.inkStrong, borderWidth: 1 }}
            trackStyle={{ width: CONTROL.lg, height: SPACE.panel, padding: 2, borderRadius: RADIUS.pill,
              backgroundColor: grants()[key] ? p.brand : p.ashActive, ...EASE_OUT }}
            thumbStyle={{ width: SPACE.lg, height: SPACE.lg, borderRadius: RADIUS.pill, backgroundColor: grants()[key] ? p.paper : p.graphite,
              transform: grants()[key] ? "translateX(16px)" : "translateX(0px)" }}>
            <Text style={{ ...text, fontSize: TYPE.control, color: key === "terminal" && !readOnly() ? p.danger : p.charcoal }}>{tr(t[key])}</Text>
          </Switch>
        ))}
      </View>
      <If when={!!risks()}><Text style={{ ...text, color: p.warning }}>{risks()}</Text></If>
      <If when={grants().terminal || initial.terminal}>
        <Text style={{ ...text, color: p.danger }}>{grants().terminal ? tr(t.terminalRisk) : tr(t.terminalRevoke)}</Text>
      </If>
      <If when={!!props.failure}><Text style={{ ...text, color: p.danger }}>{props.failure}</Text></If>
      <View style={row}>
        <Text style={{ ...text, flex: 1, minWidth: 0, color: p.charcoal }}>{review() ? grants().terminal && !initial.terminal ? tr(t.reviewTerminal) : tr(t.review) : ""}</Text>
        <Action p={p} label={tr(t.cancel)} disabled={!!props.busy} onPress={props.cancel} />
        <Action p={p} label={props.busy === "update" ? tr(t.saving) : review() ? tr(t.confirmSave) : tr(t.save)} tone="primary"
          disabled={!!props.busy || invalid()} onPress={save} />
      </View>
    </View>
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
  const editing = signal("");
  const updateError = signal("");
  const diagnostic = signal("");
  const now = signal(Date.now());
  const downloading = signal(false);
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
      if (action.op === "update") updateError.set("");
      if (action.op === "start" || action.op === "stop" || action.op === "diagnose") diagnostic.set("");
    }
    try {
      const next = await request(action);
      if (disposed || current !== revision) return;
      if (next.pending || next.running !== running()) downloading.set(false);
      if (next.running) draft.set(next.mode);
      if (next.running && next.mode === "lan") {
        const host = /^http:\/\/([\d.]+)(?=[:/]|$)/.exec(remoteAddress(next.url))?.[1];
        address.set(host && privateIPv4(host) ? host : "");
      } else if (address() && !next.addresses.includes(address())) {
        address.set("");
        diagnostic.set("");
      }
      if (next.running !== running()) diagnostic.set("");
      else if (action.op === "diagnose") diagnostic.set(next.diagnostic ?? "");
      if (action.op === "update" || !next.devices.some(device => device.id === editing())) editing.set("");
      if (!next.devices.some(device => device.id === confirm())) confirm.set("");
      now.set(Date.now());
      pollFailure.set("");
      status.set(next);
    } catch (error) {
      if (disposed || current !== revision) return;
      (poll ? pollFailure : action.op === "update" ? updateError : failure).set(error instanceof Error ? error.message : String(error));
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

  async function copy(kind: "address" | "code") {
    const state = status();
    const value = kind === "address" ? url() : (state?.expiresAt ?? 0) > Date.now() && !activeRequest().length ? state?.code : "";
    if (!running() || !value) return;
    failure.set("");
    try {
      const result = await Clipboard.writeText(value);
      if (disposed) return;
      if (result === "failed") throw new Error(tr(t.copyFailed));
      copied.set(value);
      if (copyTimer !== undefined) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => copied.set(""), 1800);
    } catch {
      if (!disposed) failure.set(tr(t.copyFailed));
    }
  }

  async function guide(link: string) {
    failure.set("");
    try {
      if ((await openUrl(link)).opened) return;
    } catch { /* 保留可手动访问的官方地址。 */ }
    if (!disposed) failure.set(tr("无法打开浏览器，请访问：%{url}", { url: link }));
  }

  function decide(id: string, allow: boolean, readOnly: boolean) {
    const item = pending();
    if (running() && item?.id === id && item.expiresAt > Date.now()) void run({ op: "decide", id, allow, readOnly });
  }

  function diagnose() {
    const addr = mode() === "lan" ? selected() : "";
    void run({ op: "diagnose", mode: mode(), ...(addr ? { address: addr } : {}) });
  }

  const title = { color: p.inkStrong, fontFamily: FONT_SANS, fontWeight: 600, fontSize: TYPE.control, lineHeight: 18 } as const;
  const text = { color: p.graphite, fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18 };
  const card = { padding: SPACE.lg, gap: GAP.group, borderRadius: RADIUS.panel, borderCurve: "continuous",
    borderWidth: 1, borderColor: p.hairline, backgroundColor: p.paper } as const;
  const number = { color: p.inkStrong, fontFamily: FONT_MONO, fontSize: TYPE.heading, fontWeight: 600, letterSpacing: 2 } as const;
  const modes: RemoteMode[] = ["tailscale", "lan"];
  const setup = () => !!status() && !running() && mode() === "tailscale";
  // 启用失败会留在后续状态里。切换网络或重新检测后，不再把旧错误当作当前结果。
  const issue = () => {
    if (status()?.mode !== mode()) return;
    if (!running() && (diagnostic() || busy() === "diagnose" || busy() === "start")) return;
    return status()?.issue;
  };
  const feedback = () => failure() || pollFailure() || (setup() ? "" : issue());
  const recovering = () => running() && !!issue() && !pollFailure() && !failure();
  const stepText = { flex: 1, minWidth: 0, gap: GAP.tight } as const;

  return (
    <Scroll testID="remote-settings" style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding: SPACE.xl, gap: GAP.section }}>
        <If when={status() === null}>
          <View style={row}>
            <Text style={title}>{pollFailure() ? tr(t.failed) : tr(t.loading)}</Text>
            <If when={!!pollFailure()}><Action p={p} label={tr(t.retry)} onPress={() => void run({ op: "status" })} /></If>
          </View>
        </If>
        <If when={status() !== null}>
          <View style={{ ...row, gap: GAP.group }}>
            <If when={!running()}>
              {modes.map(option => (
                <Button selected={mode() === option} accessibilityLabel={tr(t.mode[option])} disabled={!!busy()}
                  onPress={() => { draft.set(option); failure.set(""); diagnostic.set(""); }}
                  style={{ ...row, flex: 1, padding: SPACE.md, borderColor: p.hairlineStrong, borderWidth: 1, borderRadius: RADIUS.panel, backgroundColor: p.paper }}
                  selectedStyle={{ borderColor: p.accentBorder, backgroundColor: p.accentSoft }}
                  hoverStyle={{ borderColor: p.ink }} focusVisibleStyle={{ borderWidth: 2, borderColor: p.inkStrong }}>
                  <Icon icon={option === "lan" ? Network : Globe} size={TYPE.title} style={{ color: p.graphite }} />
                  <View style={{ flex: 1, gap: GAP.tight }}>
                    <Text style={title}>{tr(t.mode[option])}</Text>
                    <Text style={text}>{option === "lan" ? tr(t.manual) : tr(t.recommended)}</Text>
                  </View>
                  <If when={mode() === option}><Icon icon={Check} size={TYPE.title} style={{ color: p.brand }} /></If>
                </Button>
              ))}
            </If>
            <If when={running()}>
              <Text style={title}>{tr(t.mode[mode()])}</Text>
              <View style={{ flex: 1 }} />
            </If>
            <Text style={{ ...text, color: pollFailure() || issue() ? p.warning : running() ? p.success : p.graphite }}>
              {pollFailure() ? tr(t.failed) : !running() ? tr(t.disabled) : issue() ? tr("正在重连…") : tr(t.enabled)}
            </Text>
            <If when={!activeRequest().length}>
              <Action p={p} label={downloading() ? tr("收起下载") : tr("下载手机版")} selected={downloading()}
                onPress={() => downloading.set(!downloading())} />
            </If>
            <If when={!setup()}>
              <Action p={p} label={busy() === "start" ? tr(t.starting) : busy() === "stop" ? tr(t.stopping) : running() ? tr(t.stop) : tr(t.start)}
                tone={running() ? "danger" : "primary"} disabled={!!busy() || (!running() && !selected())} onPress={toggle} />
            </If>
          </View>
        </If>
        <If when={downloading()}>
          {() => <AndroidDownload p={p} api={request} close={() => downloading.set(false)} />}
        </If>
        <If when={!!feedback()}>
          <Text style={{ ...text, color: recovering() ? p.warning : p.danger }}>{recovering()
            ? tr("%{reason}。访问已暂停，恢复后会自动连接。", { reason: issue() ?? "" }) : feedback() ?? ""}</Text>
        </If>
        <If when={setup()}>
          <View style={{ ...card, paddingVertical: SPACE.md, gap: GAP.group }}>
            {guides.map(([step, link]) => (
              <View style={row}>
                <View style={stepText}>
                  <Text style={title}>{tr(step.title)}</Text>
                  <Text style={text}>{tr(step.hint)}</Text>
                  <If when={step === t.https}><Text style={{ ...text, color: p.warning }}>{tr(t.privacy)}</Text></If>
                </View>
                <Action p={p} guide label={tr(step.action)} disabled={!!busy()} onPress={() => void guide(link)} />
              </View>
            ))}
            <View style={{ ...row, borderTopWidth: 1, borderTopColor: p.hairline, paddingTop: SPACE.md }}>
              <View style={stepText}>
                <Text style={title}>{diagnostic() ? tr(t.testResult) : tr(t.testComputer)}</Text>
                <Text style={{ ...text, color: diagnostic() ? p.charcoal : p.graphite }}>{diagnostic() || tr(t.testHint)}</Text>
              </View>
              <Action p={p} guide label={busy() === "diagnose" ? tr(t.diagnosing) : tr(t.diagnose.tailscale)} disabled={!!busy()} onPress={diagnose} />
            </View>
            <View style={row}>
              <View style={stepText}>
                <Text style={title}>{issue() ? tr(t.enableFailed) : tr(t.enable)}</Text>
                <Text style={{ ...text, color: issue() ? p.danger : p.graphite }}>{issue() || tr(t.enableHint)}</Text>
              </View>
              <Action p={p} guide label={busy() === "start" ? tr(t.starting) : tr(t.start)} tone="primary" disabled={!!busy()} onPress={toggle} />
            </View>
          </View>
        </If>
        <If when={mode() === "lan"}>
          <View style={{ ...card, backgroundColor: p.warningBg, borderColor: p.warningBorder }}>
            <Text style={{ ...text, color: p.warning }}>{tr(t.lanWarning)}</Text>
            <If when={!running()}>
              <View style={{ ...row, flexWrap: "wrap" }}>
                <Text style={title}>{addresses().length ? tr(t.address) : tr(t.noAddress)}</Text>
                <Each of={addresses()} key={ip => ip}>
                  {ip => <Action p={p} label={ip()} selected={selected() === ip()} disabled={!!busy()} onPress={() => { address.set(ip()); failure.set(""); diagnostic.set(""); }} />}
                </Each>
              </View>
            </If>
          </View>
        </If>
        <If when={!!status() && !setup()}>
          <View style={row}>
            <View style={stepText}>
              <If when={!!diagnostic()}><Text style={{ ...text, color: p.charcoal }}>{diagnostic()}</Text></If>
              <Text style={text}>{tr(t.steps[mode()])}</Text>
            </View>
            <Action p={p} label={busy() === "diagnose" ? tr(t.diagnosing) : tr(t.diagnose[mode()])} disabled={!!busy()} onPress={diagnose} />
          </View>
        </If>
        <If when={running()}>
          <Each of={activeRequest()} key={item => item.id}>
            {item => {
              const id = item().id;
              return (
                <View style={{ ...card, borderColor: p.brandBorder }}>
                  <View style={row}>
                    <Text style={title}>{tr(t.check)}</Text>
                    <Text style={{ ...text, flex: 1, minWidth: 0, numberOfLines: 1 }} tooltip={tip(p, item().name)}>{item().name}</Text>
                    <Text style={text}>{tr("%{time} 后失效", { time: `${Math.floor(seconds(item().expiresAt) / 60)}:${String(seconds(item().expiresAt) % 60).padStart(2, "0")}` })}</Text>
                  </View>
                  <View style={row}>
                    <Text style={{ ...number, flex: 1 }}>{item().number}</Text>
                    <Action p={p} label={tr(t.deny)} tone="danger" disabled={!!busy()} onPress={() => decide(id, false, false)} />
                    <Action p={p} label={tr(t.view)} disabled={!!busy()} onPress={() => decide(id, true, true)} />
                    <Action p={p} label={tr(t.allow)} tone="primary" disabled={!!busy()} onPress={() => decide(id, true, false)} />
                  </View>
                  <View style={{ gap: GAP.tight }}>
                    <Text style={text}>{tr(t.verify)}</Text>
                    <Text style={{ ...text, color: p.charcoal }}>{tr(t.permissions)}</Text>
                  </View>
                </View>
              );
            }}
          </Each>
          <If when={!activeRequest().length && !downloading()}>
          <View style={card}>
            <View style={row}>
              <Text style={title}>{tr(t.pair)}</Text>
              <Text style={{ ...text, fontFamily: FONT_MONO, flex: 1, minWidth: 0 }}>{url()}</Text>
              <Action p={p} label={copied() && copied() === url() ? t.copied : t.copy} disabled={!url()} onPress={() => void copy("address")} />
            </View>
            <View style={{ ...row, gap: GAP.block }}>
              <If when={!!seconds(status()?.expiresAt) && validQr()}>
                <Image src={status()?.qr} accessibilityLabel={tr(t.qr)} onError={() => failedQr.set(status()?.qr ?? "")}
                  style={{ width: 148, height: 148, objectFit: "contain", flexShrink: 0 }} />
              </If>
              <View style={{ flex: 1, minWidth: 0, alignItems: "flex-start", gap: GAP.group }}>
                <View style={{ gap: GAP.tight }}>
                  <Text style={{ ...text, color: p.charcoal }}>{seconds(status()?.expiresAt) && status()?.code ? validQr() ? tr(t.scan) : tr(t.enter) : tr(t.expired)}</Text>
                  <If when={!!seconds(status()?.expiresAt) && !!status()?.code}><Text style={text}>{tr(t.afterScan)}</Text></If>
                </View>
                <View style={row}>
                  <If when={!!seconds(status()?.expiresAt) && !!status()?.code}>
                    <Text style={number}>{status()?.code ?? ""}</Text>
                    <Text style={text}>{t.expires(seconds(status()?.expiresAt))}</Text>
                    <Action p={p} label={copied() === status()?.code ? t.copiedCode : t.copyCode} disabled={!!busy()} onPress={() => void copy("code")} />
                  </If>
                  <Action p={p} label={tr(t.refresh)} disabled={!!busy()} onPress={() => void run({ op: "refresh" })} />
                </View>
              </View>
            </View>
          </View>
          </If>
        </If>
        <If when={!!status()}>
          <View style={{ gap: GAP.related }}>
            <Text style={title}>{tr(t.devices)}</Text>
            <Text style={text}>{mode() === "lan" ? tr(t.temporary) : tr(t.remembered)}</Text>
            <View style={{ ...card, paddingVertical: 0, gap: 0 }}>
              <If when={!status()?.devices.length}><Text style={{ ...text, paddingVertical: SPACE.md }}>{tr(t.empty)}</Text></If>
              <Each of={status()?.devices ?? []} key={device => device.id}>
                {(device, index) => (
                  <View style={{ gap: GAP.group, paddingVertical: SPACE.md, borderTopWidth: index() ? 1 : 0, borderTopColor: p.hairline }}>
                    <View style={row}>
                      <Icon icon={Smartphone} size={TYPE.title} style={{ color: p.graphite }} />
                      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                        <View style={row}>
                          <Text style={{ ...title, flexShrink: 1, numberOfLines: 1 }} tooltip={tip(p, device().name)}>{device().name}</Text>
                          <If when={!!device().note}>
                            <Text style={{ ...text, flexShrink: 1, numberOfLines: 1 }} tooltip={tip(p, device().note ?? "")}>{device().note ?? ""}</Text>
                          </If>
                        </View>
                        <Text style={text}>{deviceDetails(device(), now())}</Text>
                      </View>
                      <Text style={{ ...text, color: device().online ? p.success : p.graphite }}>{device().online ? tr(t.online) : tr(t.offline)}</Text>
                      <If when={!editing()}>
                        <If when={confirm() === device().id}>
                          <Action p={p} label={tr(t.cancel)} onPress={() => confirm.set("")} />
                        </If>
                        <If when={confirm() !== device().id}>
                          <Action p={p} label={tr(t.editDevice)} name={tr("编辑 %{name}", { name: device().name })} disabled={!!busy()}
                            onPress={() => { confirm.set(""); updateError.set(""); editing.set(device().id); }} />
                        </If>
                        <Action p={p} label={confirm() === device().id ? tr(t.confirm) : tr(t.revoke)} tone="danger" disabled={!!busy()}
                          name={confirm() === device().id ? tr("确认撤销 %{name}", { name: device().name }) : tr("撤销 %{name}", { name: device().name })}
                          onPress={() => {
                            const id = device().id;
                            if (confirm() !== id) confirm.set(id);
                            else void run({ op: "revoke", id });
                          }} />
                      </If>
                    </View>
                    <If when={editing() === device().id}>
                      {() => <DeviceEditor p={p} device={device()} busy={busy()} failure={updateError()}
                        cancel={() => editing.set("")} save={update => void run(update)} />}
                    </If>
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
