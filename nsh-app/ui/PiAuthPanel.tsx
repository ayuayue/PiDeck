import { cleanup, computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { ArrowLeft, ExternalLink } from "nsh-icon-lucide";
import type { PiAuthApi, PiAuthProvider, PiAuthState } from "./api";
import { ProviderBadge } from "./ComposerPickers";
import { tr } from "./i18n";
import { Btn, Card, inputStyle } from "./SettingsControls";
import { FONT_MONO, GAP, SPACE, TYPE, type Palette } from "./theme";
import { Spinner } from "./widgets";

export function PiAuthPanel(props: {
  p: Palette; api: PiAuthApi; authType: (id: string) => string | undefined;
  onBack: () => void; onOpen: (url: string) => void; onCopy: (code: string) => void;
  onSaved: (provider: string) => void;
}) {
  const { p, api } = props;
  const providers = signal<PiAuthProvider[]>([]);
  const query = signal("");
  const loading = signal(true);
  const error = signal("");
  const active = signal<PiAuthProvider | null>(null);
  const state = signal<PiAuthState>({ done: false });
  const input = signal("");
  const sending = signal(false);
  const filtered = computed(() => {
    const q = query().trim().toLowerCase();
    return providers().filter(item => `${item.id} ${item.name} ${item.oauth ? `oauth ${item.oauth}` : ""}`.toLowerCase().includes(q));
  });
  let revision = 0;
  let ticket = "";
  let timer = 0;
  function stop() {
    revision++;
    clearTimeout(timer);
    if (ticket) void api.cancel(ticket).catch(() => {});
    ticket = "";
    active.set(null);
    input.set("");
    sending.set(false);
    state.set({ done: false });
  }
  cleanup(stop);

  async function load() {
    const current = revision;
    error.set("");
    loading.set(true);
    try {
      const list = await api.list();
      if (current === revision) providers.set(list.sort((a, b) => Number(!!b.oauth) - Number(!!a.oauth)));
    } catch (err) {
      if (current === revision) error.set(String(err));
    } finally { if (current === revision) loading.set(false); }
  }
  void load();

  // Serialize answers and polls. A browser callback can supersede a manual-code prompt.
  async function advance(current: number, answer?: { id: number; value: string }) {
    clearTimeout(timer);
    try {
      if (answer) {
        sending.set(true);
        await api.answer(ticket, answer.id, answer.value);
        if (revision !== current) return;
        input.set("");
      }
      const next = await api.poll(ticket);
      if (revision !== current) return;
      if (next.done) {
        const id = active()!.id;
        ticket = "";
        stop();
        props.onSaved(id);
        return;
      }
      if (next.prompt?.id !== state().prompt?.id) input.set("");
      state.set(next);
      sending.set(false);
      if (!next.prompt || next.prompt.type === "manual_code") timer = setTimeout(() => void advance(current), 600);
    } catch (err) {
      if (revision === current) { stop(); error.set(String(err)); }
    }
  }
  async function start(provider: PiAuthProvider, method: "api_key" | "oauth") {
    if (active()) return;
    const current = ++revision;
    active.set(provider);
    error.set("");
    try {
      const result = await api.start(provider.id, method);
      if (current !== revision) return void api.cancel(result.ticket).catch(() => {});
      ticket = result.ticket;
      void advance(current);
    } catch (err) {
      if (current === revision) { stop(); error.set(String(err)); }
    }
  }
  function submit(id: number, value: string) {
    if (!sending() && state().prompt?.id === id) void advance(++revision, { id, value });
  }

  const row = { flexDirection: "row", alignItems: "center", gap: GAP.related, flexWrap: "wrap" } as const;
  const caption = { fontSize: TYPE.caption, color: p.graphite, lineHeight: 18 } as const;
  const title = { fontSize: TYPE.body, fontWeight: 600, color: p.inkStrong, lineHeight: 20 } as const;
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding: SPACE.lg, gap: GAP.related, backgroundColor: p.paper, borderBottomWidth: 1, borderBottomColor: p.hairline }}>
        <View style={row}>
          <Text style={{ ...title, flex: 1 }}>{active()?.name ?? "pi Auth"}</Text>
          <If when={!!active()} else={<Btn p={p} small tone="ghost" icon={ArrowLeft} label="返回" onPress={props.onBack} />}>
            <Btn p={p} small label="取消登录" onPress={stop} />
          </If>
        </View>
        <If when={!active()}>
          <Text style={caption}>{tr("使用本机 pi 的登录方式，凭据保存到 auth.json，无需手填模型。")}</Text>
          <Input style={inputStyle(p)} accessibilityLabel={tr("搜索 pi 供应商")} placeholder={tr("搜索供应商，或输入 OAuth 筛选")}
            value={query()} onChange={({ value }) => query.set(value)} />
        </If>
      </View>
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ padding: SPACE.lg, gap: GAP.group }}>
          <If when={!!error()}>
            <Text style={{ ...caption, color: p.danger }}>{tr(error())}</Text>
            <If when={!providers().length}><Btn p={p} label="重新加载" onPress={() => void load()} /></If>
          </If>
          <If when={loading() || (!!active() && !state().prompt && !state().browser)}><Spinner p={p} size={18} /></If>
          <If when={!active() && !loading() && !error() && !filtered().length}>
            <Text style={caption}>{tr("没有匹配的 pi 供应商")}</Text>
          </If>
          <If when={!active() && !!filtered().length}>
            <Card p={p}>
              <Each of={filtered()} key={item => item.id}>
                {(item) => (
                  <View style={{ ...row, padding: SPACE.md, borderBottomWidth: 1, borderBottomColor: p.hairline }}>
                    <ProviderBadge provider={item().id} size={24} />
                    <View style={{ flex: 1, minWidth: 110 }}>
                      <Text style={title}>{item().name}</Text>
                      <Text style={caption}>{item().id}{props.authType(item().id) ? ` · ${props.authType(item().id) === "oauth" ? "OAuth" : tr("已配置")}` : ""}</Text>
                    </View>
                    <If when={item().apiKey}>
                      <Btn p={p} small label="API Key" accessibilityLabel={`API Key ${item().id}`} onPress={() => void start(item(), "api_key")} />
                    </If>
                    <If when={!!item().oauth}>
                      <Btn p={p} small tone="primary" label="OAuth 登录" accessibilityLabel={`OAuth ${item().id}`} onPress={() => void start(item(), "oauth")} />
                    </If>
                  </View>
                )}
              </Each>
            </Card>
          </If>
          <If when={!!state().browser}>
            <Card p={p} style={{ padding: SPACE.lg, gap: GAP.group }}>
              <Text style={title}>{tr("请在浏览器中完成授权")}</Text>
              <If when={!!state().browser?.instructions}><Text style={caption}>{state().browser?.instructions}</Text></If>
              <If when={!!state().browser?.code}>
                <View style={row}>
                  <Text style={{ ...title, fontFamily: FONT_MONO }}>{state().browser?.code}</Text>
                  <Btn p={p} small label="复制设备码" onPress={() => props.onCopy(state().browser!.code!)} />
                </View>
              </If>
              <View style={row}><Btn p={p} tone="primary" icon={ExternalLink} label="打开授权页面" onPress={() => props.onOpen(state().browser!.url)} /></View>
            </Card>
          </If>
          <Each of={state().prompt ? [state().prompt!] : []} key={step => String(step.id)}>
            {(step) => (
              <Card p={p} style={{ padding: SPACE.lg, gap: GAP.group }}>
                <Text style={title}>{tr(step().message)}</Text>
                <If when={step().type === "select"} else={
                  <View style={{ gap: GAP.related }}>
                    <Input style={inputStyle(p)} accessibilityLabel={tr("登录信息")} value={input()} masked={step().type !== "text"}
                      placeholder={step().placeholder ?? ""} onChange={({ value }) => input.set(value)} />
                    <View style={row}><Btn p={p} label="继续" tone="primary" disabled={sending()} onPress={() => submit(step().id, input().trim())} /></View>
                  </View>
                }>
                  <Each of={step().options ?? []} key={option => option.id}>
                    {option => <Btn p={p} label={option().label} disabled={sending()} onPress={() => submit(step().id, option().id)} />}
                  </Each>
                </If>
              </Card>
            )}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}
