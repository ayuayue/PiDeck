import { computed, openUrl, Scroll, signal, Text, View } from "nsh";
import { Input, Tab, Tabs } from "nsh/base";
import { ArrowLeft, Plus } from "nsh-icon-lucide";
import type { PiResource } from "./api";
import { Btn, Card, inputStyle } from "./SettingsControls";
import { CONTROL, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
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
  const error = signal("");
  const values = signal<string[]>([]);
  const matches = computed(() => {
    const q = query().trim().toLowerCase();
    return presets.filter(s => (category() === "all" || category() === s.category) &&
      `${s.id} ${s.title} ${s.description} ${categories[s.category]} ${endpoint(s)}`.toLowerCase().includes(q));
  });
  const hint = { fontFamily: FONT_SANS, color: p.graphite, fontSize: TYPE.caption, lineHeight: 18 };
  const title = { ...hint, fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong } as const;
  function choose(s: Preset | null) {
    values.set([]);
    error.set("");
    selected.set(s);
  }
  async function add(s: Preset) {
    if (props.busy || names().has(serverKey(s.id))) return;
    error.set("");
    try {
      const server = buildServer(s, selected() === s ? values() : []);
      if (await props.onAdd(s.id, JSON.stringify(server))) {
        added.set(s.id);
        choose(null);
      }
    } catch (e) { error.set(e instanceof Error ? e.message : String(e)); }
  }
  async function docs(s: Preset) {
    try { if ((await openUrl(s.docs)).opened) return; } catch { /* 显示可复制的公开地址 */ }
    error.set(`无法打开文档：${s.docs}`);
  }
  return (
    <View style={{ flex: 1, minHeight: 0, gap: GAP.group }}>
      <If when={!!error()}><Text style={{ ...hint, color: p.danger }}>{error()}</Text></If>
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
                  <Text style={{ ...title, flex: 1, fontSize: TYPE.body }}>{s.title}</Text>
                  <Btn p={p} label="服务文档" tone="ghost" onPress={() => void docs(s)} />
                  <Btn p={p} label="取消" disabled={props.busy} onPress={() => choose(null)} />
                  <Btn p={p} label="保存并添加" tone="primary" disabled={props.busy || incomplete() || names().has(serverKey(s.id))} onPress={() => void add(s)} />
                </View>
                <View style={{ gap: GAP.tight }}>
                  <Text style={hint}>{s.description}</Text>
                  <Text style={{ ...hint, fontFamily: FONT_MONO }}>{endpoint(s)}</Text>
                </View>
                {fields.map((field, i) => (
                  <View style={{ gap: GAP.tight }}>
                    <Text style={{ ...title, fontWeight: 500 }}>{field.label}</Text>
                    <Input masked autoComplete="off" accessibilityLabel={field.label} value={values()[i] ?? ""} readonly={props.busy}
                      placeholder={field.optional ? "可留空，使用免费额度" : "请输入凭证原值"} style={inputStyle(p)}
                      onChange={({ value }) => { const copy = [...values()]; copy[i] = value; values.set(copy); error.set(""); }} />
                  </View>
                ))}
                <Text style={hint}>{s.oauth ? `保存后在终端运行 pi mcp login ${s.id}，按浏览器提示完成授权。` :
                  `凭证以明文保存在本机 mcp.json。${destination === "args" ? "凭证会作为命令行参数传入，可能出现在进程列表中。" : destination === "url-query" ? "密钥会写入请求地址，可能出现在日志中。" : destination === "env" ? "通过环境变量传给本地服务。" : "通过 HTTP 请求头发送，请勿添加 Bearer 前缀。"}`}</Text>
              </Card>
            </Scroll>
          );
        }}
      </If>
      <If when={!selected()}>
        <View style={row}>
          <Btn p={p} icon={ArrowLeft} label="返回已配置" disabled={props.busy} onPress={props.onBack} />
          <Input accessibilityLabel="搜索内置服务" placeholder="搜索内置服务或用途" value={query()} style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
            onChange={({ value }) => { query.set(value); added.set(""); }} />
          <Text style={hint}>{matches().length} 项</Text>
        </View>
        <Tabs accessibilityLabel="内置服务分类" style={{ ...row, gap: 0, alignSelf: "flex-start", backgroundColor: p.ash, padding: SPACE.xs, borderRadius: RADIUS.control }}
          indicatorStyle={{ top: SPACE.xs, bottom: SPACE.xs, backgroundColor: p.paper, boxShadow: p.shadowSegment, borderRadius: RADIUS.xs }}>
          {Object.entries(filters).map(([key, label]) => (
            <Tab selected={category() === key} accessibilityLabel={`服务分类 ${label}`} onPress={() => category.set(key)}
              style={{ height: CONTROL.sm, paddingHorizontal: SPACE.md, justifyContent: "center" }}>
              <Text style={{ ...hint, color: category() === key ? p.inkStrong : p.slate }}>{label}</Text>
            </Tab>
          ))}
        </Tabs>
        <Text style={hint}>远程服务会接收查询内容。npx（Node.js）和 uvx（uv）会下载并在本机执行第三方程序。</Text>
        <Scroll style={{ flex: 1, minHeight: 0 }}>
          <Card p={p}>
            <If when={!matches().length}><Text style={{ ...hint, padding: SPACE.xl }}>没有匹配的内置服务，请更换分类或关键词。</Text></If>
            <Each of={matches()} key={s => s.id}>
              {(s, index) => (
                <View style={{ ...row, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.sm, borderTopWidth: index() ? 1 : 0, borderTopColor: p.hairline }}>
                  <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                    <View style={row}>
                      <Text style={title}>{s().title}</Text>
                      <Text style={{ ...hint, flex: 1, color: p.slate }}>{s().description}</Text>
                    </View>
                    <Text style={{ ...hint, fontFamily: FONT_MONO }}>{endpoint(s())}</Text>
                  </View>
                  <If when={names().has(serverKey(s().id))} else={
                    <View style={row}>
                      <If when={!!s().fields && !required(s())}>
                        <Btn p={p} small tone="ghost" label="填密钥" accessibilityLabel={`配置 ${s().title}`} disabled={props.busy} onPress={() => choose(s())} />
                      </If>
                      <If when={required(s()) || s().oauth} else={
                        <Btn p={p} small icon={Plus} label="添加" accessibilityLabel={`添加 ${s().title}`} disabled={props.busy} onPress={() => void add(s())} />
                      }>
                        <Btn p={p} small label={s().oauth ? "OAuth 授权" : "配置"} accessibilityLabel={`配置 ${s().title}`} disabled={props.busy} onPress={() => choose(s())} />
                      </If>
                    </View>
                  }>
                    <Text style={{ ...hint, color: added() === s().id ? p.success : p.graphite }}>
                      {added() === s().id ? (s().oauth ? `请运行 pi mcp login ${s().id}` : "已添加，重启 Agent 后生效") : "已配置同名服务"}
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
