import { computed, openUrl, Scroll, signal, Text, View } from "nsh";
import { Input, Tab, Tabs } from "nsh/base";
import { ArrowLeft, Plus } from "nsh-icon-lucide";
import { tr } from './i18n';
import { ResourceMessageError, resourceMessage } from './i18n/resources';
import type { PiResource } from "./api";
import { Btn, Card, inputStyle } from "./SettingsControls";
import { CONTROL, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { McpLogo } from "./McpLogo";
import { buildServer, categories, presets, type Preset } from "./mcpPresets";

const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
const filters = { all: "全部", ...categories };
const serverKey = (name: string) => name.replace(/-/g, "_");
const endpoint = (s: Preset) => s.server.url ?? [s.server.command, ...s.server.args ?? []].join(" ");
const required = (s: Preset) => s.fields?.some(f => !f.optional);

export function McpCatalog(props: {
  p: Palette;
  items: PiResource[];
  busy: boolean;
  onBack: () => void;
  onAdd: (id: string, content: string) => Promise<boolean>;
}) {
  const p = props.p;
  const names = computed(() => new Set(props.items.map(item => serverKey(item.id))));
  const query = signal("");
  const category = signal("all");
  const selected = signal<Preset | null>(null);
  const added = signal("");
  const error = signal<Error | null>(null);
  const values = signal<string[]>([]);
  const matches = computed(() => {
    const q = query().trim().toLowerCase();
    return presets.filter(s => (category() === "all" || category() === s.category) &&
      (`${s.id} ${s.title} ${s.description} ${categories[s.category]} ${endpoint(s)}`.toLowerCase().includes(q) ||
        `${tr(s.title)} ${tr(s.description)} ${tr(categories[s.category])}`.toLowerCase().includes(q)));
  });
  const hint = { fontFamily: FONT_SANS, color: p.graphite, fontSize: TYPE.caption, lineHeight: 18 };
  const title = { ...hint, fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong } as const;
  function choose(s: Preset | null) {
    values.set([]);
    error.set(null);
    selected.set(s);
  }
  async function add(s: Preset) {
    if (props.busy || names().has(serverKey(s.id))) return;
    error.set(null);
    try {
      const server = buildServer(s, selected() === s ? values() : []);
      if (await props.onAdd(s.id, JSON.stringify(server))) {
        added.set(s.id);
        choose(null);
      }
    } catch (e) { error.set(e instanceof Error ? e : new Error(String(e))); }
  }
  async function docs(s: Preset) {
    try { if ((await openUrl(s.docs)).opened) return; } catch { /* 显示可复制的公开地址 */ }
    error.set(new ResourceMessageError(() => tr("无法打开文档：%{url}", { url: s.docs })));
  }
  return (
    <View style={{ flex: 1, minHeight: 0, gap: GAP.group }}>
      <If when={!!error()}><Text style={{ ...hint, color: p.danger }}>{resourceMessage(error())}</Text></If>
      <If when={!!selected()}>
        {() => {
          const s = selected()!;
          const fields = s.fields ?? [];
          const incomplete = () => fields.some((f, i) => !f.optional && !values()[i]?.trim());
          const destination = fields[0]?.kind;
          return (
            <Scroll style={{ flex: 1, minHeight: 0 }}>
              <Card p={p} style={{ padding: SPACE.lg, gap: GAP.group }}>
                <View style={row}>
                  <McpLogo id={s.id} p={p} />
                  <Text style={{ ...title, flex: 1, fontSize: TYPE.body }}>{tr(s.title)}</Text>
                  <Btn p={p} label="服务文档" tone="ghost" onPress={() => void docs(s)} />
                  <Btn p={p} label="取消" disabled={props.busy} onPress={() => choose(null)} />
                  <Btn p={p} label="保存并添加" tone="primary" disabled={props.busy || incomplete() || names().has(serverKey(s.id))} onPress={() => void add(s)} />
                </View>
                <View style={{ gap: GAP.tight }}>
                  <Text style={hint}>{tr(s.description)}</Text>
                  <Text style={{ ...hint, fontFamily: FONT_MONO }}>{endpoint(s)}</Text>
                </View>
                {fields.map((field, i) => (
                  <View style={{ gap: GAP.tight }}>
                    <Text style={{ ...title, fontWeight: 500 }}>{tr(field.label)}</Text>
                    <Input masked autoComplete="off" accessibilityLabel={tr(field.label)} value={values()[i] ?? ""} readonly={props.busy}
                      placeholder={tr(field.optional ? "可留空，使用免费额度" : "请输入凭证原值")} style={inputStyle(p)}
                      onChange={({ value }) => { const copy = [...values()]; copy[i] = value; values.set(copy); error.set(null); }} />
                  </View>
                ))}
                <Text style={hint}>{s.oauth ? tr("保存后在终端运行 pi mcp login %{id}，按浏览器提示完成授权。", { id: s.id }) :
                  tr("凭证以明文保存在本机 mcp.json。%{detail}", { detail: tr(destination === "args" ? "凭证会作为命令行参数传入，可能出现在进程列表中。" : destination === "url-query" ? "密钥会写入请求地址，可能出现在日志中。" : destination === "env" ? "通过环境变量传给本地服务。" : "通过 HTTP 请求头发送，请勿添加 Bearer 前缀。") })}</Text>
              </Card>
            </Scroll>
          );
        }}
      </If>
      <If when={!selected()}>
        <View style={row}>
          <Btn p={p} icon={ArrowLeft} label="返回已配置" disabled={props.busy} onPress={props.onBack} />
          <Input accessibilityLabel={tr("搜索内置服务")} placeholder={tr("搜索内置服务或用途")} value={query()} style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
            onChange={({ value }) => { query.set(value); added.set(""); }} />
          <Text style={hint}>{tr("%{count} 项", { count: matches().length })}</Text>
        </View>
        <Tabs accessibilityLabel={tr("内置服务分类")} style={{ ...row, gap: 0, alignSelf: "flex-start", backgroundColor: p.ash, padding: SPACE.xs, borderRadius: RADIUS.control }}
          indicatorStyle={{ top: SPACE.xs, bottom: SPACE.xs, backgroundColor: p.paper, boxShadow: p.shadowSegment, borderRadius: RADIUS.xs }}>
          {Object.entries(filters).map(([key, label]) => (
            <Tab selected={category() === key} accessibilityLabel={tr("服务分类 %{label}", { label: tr(label) })} onPress={() => category.set(key)}
              style={{ height: CONTROL.sm, paddingHorizontal: SPACE.md, justifyContent: "center" }}>
              <Text style={{ ...hint, color: category() === key ? p.inkStrong : p.slate }}>{tr(label)}</Text>
            </Tab>
          ))}
        </Tabs>
        <Text style={hint}>{tr("远程服务会接收查询内容。npx（Node.js）和 uvx（uv）会下载并在本机执行第三方程序。")}</Text>
        <Scroll style={{ flex: 1, minHeight: 0 }}>
          <Card p={p}>
            <If when={!matches().length}><Text style={{ ...hint, padding: SPACE.xl }}>{tr("没有匹配的内置服务，请更换分类或关键词。")}</Text></If>
            <Each of={matches()} key={s => s.id}>
              {(s, index) => (
                <View style={{ ...row, gap: GAP.group, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, borderTopWidth: index() ? 1 : 0, borderTopColor: p.hairline }}>
                  <McpLogo id={s().id} p={p} />
                  <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                    <View style={row}>
                      <Text style={title}>{tr(s().title)}</Text>
                      <Text style={{ ...hint, flex: 1, color: p.slate }}>{tr(s().description)}</Text>
                    </View>
                    <Text style={{ ...hint, fontFamily: FONT_MONO }}>{endpoint(s())}</Text>
                  </View>
                  <If when={names().has(serverKey(s().id))} else={
                    <View style={row}>
                      <If when={!!s().fields && !required(s())}>
                        <Btn p={p} small tone="ghost" label="填密钥" accessibilityLabel={tr("配置 %{name}", { name: tr(s().title) })} disabled={props.busy} onPress={() => choose(s())} />
                      </If>
                      <If when={required(s()) || s().oauth} else={
                        <Btn p={p} small icon={Plus} label="添加" accessibilityLabel={tr("添加 %{name}", { name: tr(s().title) })} disabled={props.busy} onPress={() => void add(s())} />
                      }>
                        <Btn p={p} small label={s().oauth ? "OAuth 授权" : "配置"} accessibilityLabel={tr("配置 %{name}", { name: tr(s().title) })} disabled={props.busy} onPress={() => choose(s())} />
                      </If>
                    </View>
                  }>
                    <Text style={{ ...hint, color: added() === s().id ? p.success : p.graphite }}>
                      {added() === s().id ? (s().oauth ? tr("请运行 pi mcp login %{id}", { id: s().id }) : tr("已添加，重启 Agent 后生效")) : tr("已配置同名服务")}
                    </Text>
                  </If>
                </View>
              )}
            </Each>
          </Card>
        </Scroll>
      </If>
    </View>
  );
}
