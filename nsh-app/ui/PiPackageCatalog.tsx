import { computed, openUrl, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { ArrowLeft, ExternalLink, Search } from "nsh-icon-lucide";
import { tr } from './i18n';
import { ResourceMessageError, resourceMessage } from './i18n/resources';
import type { PideckApi, PiResource } from "./api";
import type { MarketPackage } from "./piMarket";
import { Btn, Card, inputStyle } from "./SettingsControls";
import { FONT_SANS, GAP, SPACE, TYPE, type Palette } from "./theme";
import { tip } from "./widgets";

const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
const downloads = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n);

export function PiMarket(props: {
  p: Palette; api: PideckApi; items: PiResource[]; busy: boolean;
  onBack: () => void; onInstall: (source: string) => Promise<boolean>;
}) {
  const { p, api } = props;
  const query = signal("");
  const results = signal<MarketPackage[]>([]);
  const limit = signal(16);
  const loading = signal(false);
  const note = signal<Error | null>(null);
  const retryable = signal(false);
  const selected = signal("");
  const width = signal(0);
  const columns = () => width() < 550 ? 1 : 2;
  const hint = { fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18, color: p.graphite };
  const title = { ...hint, fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong } as const;
  const configured = computed(() => new Map(props.items.filter(i => i.package).map(i => [i.identity ?? i.name, i])));
  const existing = (source: string) => configured().get(source.replace(/([^:])@[^/]+$/, "$1"));
  async function search(refresh = false) {
    if (loading() || props.busy) return;
    loading.set(true);
    selected.set("");
    limit.set(16);
    note.set(null);
    retryable.set(false);
    results.set([]);
    try {
      const reply = await api.searchPiMarket(query(), refresh);
      results.set(reply.packages);
      if (reply.warning) {
        retryable.set(true);
        note.set(new ResourceMessageError(() => reply.warning ?? ""));
      }
    } catch (e) { note.set(e instanceof Error ? e : new Error(String(e))); }
    finally { loading.set(false); }
  }
  async function visit(pkg: MarketPackage) {
    const url = pkg.repo ?? `https://www.npmjs.com/package/${pkg.name.replace(/([^:])@[^/]+$/, "$1")}`;
    try { if ((await openUrl(url)).opened) return; } catch { /* 显示公开地址 */ }
    retryable.set(false);
    note.set(new ResourceMessageError(() => tr("无法打开：%{url}", { url })));
  }
  void search();
  return (
    <View style={{ flex: 1, minHeight: 0, gap: GAP.group }} onLayout={({ bounds }) => width.set(Math.floor(bounds.size.width))}>
      <View style={row}>
        <Btn p={p} label="已配置" accessibilityLabel="返回已配置" icon={ArrowLeft} tone="ghost" disabled={props.busy} onPress={props.onBack} />
        <Input accessibilityLabel={tr("搜索 Pi 包")} placeholder={tr("在 npm 搜索 Pi 包，或输入 npm:包名、GitHub 地址")} value={query()}
          readonly={props.busy || loading()} style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
          onChange={({ value }) => { query.set(value); selected.set(""); }} onSubmit={() => void search(true)} />
        <Btn p={p} icon={Search} label="搜索" disabled={props.busy || loading()} tone="primary" onPress={() => void search(true)} />
      </View>
      <If when={!!note()}>
        <View style={row}>
          <Text style={{ ...hint, flex: 1, color: p.danger }}>{resourceMessage(note())}</Text>
          <If when={retryable()}><Btn p={p} small label="重试" disabled={props.busy || loading()} onPress={() => void search(true)} /></If>
        </View>
      </If>
      <If when={!!selected()} else={
        <If when={!note() || !!results().length}>
          <View style={row}>
            <Text style={{ ...title, flex: 1 }}>{loading() ? tr("正在连接 npm…") : tr("发现 Pi 包 · %{count}", { count: results().length })}</Text>
            <Text style={hint}>{tr("npm · 近一个月下载量")}</Text>
          </View>
        </If>
      }>
        <Card p={p} style={{ ...row, padding: SPACE.md }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={title}>{selected()}</Text>
            <Text style={hint}>{tr("安装和加载可能执行第三方代码，请确认信任该来源。")}</Text>
          </View>
          <Btn p={p} small label="取消" disabled={props.busy} onPress={() => selected.set("")} />
          <Btn p={p} small label={props.busy ? "安装中…" : "确认安装"} disabled={props.busy} tone="primary"
            onPress={async () => { if (await props.onInstall(selected())) selected.set(""); }} />
        </Card>
      </If>
      <If when={!loading()}>
        <Scroll style={{ flex: 1, minHeight: 0 }}>
          <If when={!results().length && !note()}><Text style={hint}>{tr("没有找到 Pi 包。可换关键词搜索，或用 npm:包名 直接安装。")}</Text></If>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.group }}>
            <Each of={results().slice(0, limit())} key={pkg => pkg.source}>
              {pkg => (
                <View style={{ width: Math.floor((width() - GAP.group * (columns() - 1)) / columns()) }}>
                  <Card p={p} style={{ padding: SPACE.md, gap: GAP.related }}>
                    <View tooltip={tip(p, pkg().source)}>
                      <Text style={{ ...title, numberOfLines: 1 }}>{pkg().name}</Text>
                      <Text style={{ ...hint, numberOfLines: 1 }}>{[pkg().publisher, pkg().version && `v${pkg().version}`].filter(Boolean).join("  ·  ")}</Text>
                    </View>
                    <View tooltip={tip(p, pkg().description)} style={{ height: 36 }}>
                      <Text style={{ ...hint, color: p.charcoal, numberOfLines: 2 }}>{pkg().description || tr("暂无简介")}</Text>
                    </View>
                    <View style={row}>
                      <Text style={hint}>{pkg().downloads ? `↓ ${downloads(pkg().downloads)}` : ""}</Text>
                      <Btn p={p} small icon={ExternalLink} label={pkg().repo ? "源码" : "npm"} tone="ghost" onPress={() => void visit(pkg())} />
                      <View style={{ flex: 1 }} />
                      <If when={!!existing(pkg().source)} else={
                        <Btn p={p} small label="安装" accessibilityLabel={tr("安装 %{name}", { name: pkg().name })} disabled={props.busy} onPress={() => selected.set(pkg().source)} />
                      }>
                        <Text style={{ ...hint, color: p.success }}>{tr(existing(pkg().source)?.installed ? "已安装" : "已配置")}</Text>
                      </If>
                    </View>
                  </Card>
                </View>
              )}
            </Each>
          </View>
          <If when={results().length > limit()}><Btn p={p} label="加载更多" tone="ghost" onPress={() => limit.set(limit() + 16)} /></If>
        </Scroll>
      </If>
    </View>
  );
}
