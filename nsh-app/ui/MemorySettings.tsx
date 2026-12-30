import { computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Plus } from "nsh-icon-lucide";
import type { MemoryAction, MemoryItem, MemoryState } from "./api";
import { Btn, Card, inputStyle, Row } from "./SettingsControls";
import { Toggle } from "./SettingsToggle";
import { FONT_SANS, GAP, SPACE, TYPE, type Palette } from "./theme";
import type { Workbench } from "./workbench";

const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;

export function MemorySettings(props: { p: Palette; wb: Workbench }) {
  const { p, wb } = props;
  const state = signal<MemoryState | null>(null);
  const busy = signal(false);
  const error = signal("");
  const query = signal("");
  const editing = signal<number | null>(null);
  const confirm = signal<number | null>(null);
  const content = signal("");
  const scope = signal("");
  const global = signal(false);
  const pinned = signal(false);
  const temporary = signal(false);
  const hint = { fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18, color: p.graphite };
  const title = { fontFamily: FONT_SANS, fontSize: TYPE.body, fontWeight: 600, color: p.inkStrong } as const;
  const project = (id: string) => id ? wb.projects().find(item => item.id === id)?.name ?? id : "全局";
  const matches = computed(() => {
    const q = query().trim().toLowerCase();
    return (state()?.items ?? []).filter(item => !q || `${project(item.project)} ${item.content}`.toLowerCase().includes(q));
  });
  function describe(item: MemoryItem) {
    const source = item.source === "manual" ? "手动" : item.source === "pi" ? "Pi" : `ACP · ${item.source.slice(4)}`;
    const expiry = item.expires ? ` · ${new Date(item.expires).toISOString().slice(0, 10)} 到期 (UTC)` : "";
    return `${project(item.project)} · ${source} · ${item.pinned ? "优先带入" : "相关时带入"}${expiry}`;
  }
  async function run(action: MemoryAction) {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      state.set(await wb.api.memory(action));
      if (action.action === "save") {
        editing.set(null);
        query.set("");
      }
      confirm.set(null);
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      busy.set(false);
    }
  }
  function edit(item?: MemoryItem) {
    confirm.set(null);
    error.set("");
    content.set(item?.content ?? "");
    scope.set(item?.project || wb.selectedProjectId() || "");
    global.set(item ? !item.project : !scope());
    pinned.set(item?.pinned ?? false);
    temporary.set(!!item?.expires);
    editing.set(item?.id ?? 0);
  }
  const invalid = () => !content().trim() || Array.from(content().trim()).length > 400;
  void run({ action: "list" });
  return (
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding: SPACE.xl, gap: GAP.section }}>
        <Card p={p}>
          <Row p={p} last title="启用记忆" desc="聊天时向当前后端发送相关记忆，最多 5 条。关闭后保留本地记录。">
            <Toggle p={p} label="启用记忆" checked={!!state()?.enabled} disabled={!state() || busy()}
              onChange={enabled => void run({ action: "configure", enabled, learn: !!state()?.learn })} />
          </Row>
          <Row p={p} title="自动记住项目偏好" desc="成功回复后，从“记住…”“我偏好…”等短句中提取。请勿输入密钥或隐私信息。">
            <Toggle p={p} label="自动记住项目偏好" checked={!!state()?.learn} disabled={!state()?.enabled || busy()}
              onChange={learn => void run({ action: "configure", enabled: !!state()?.enabled, learn })} />
          </Row>
        </Card>
        <If when={!!error()}>
          <View style={row}>
            <Text style={{ ...hint, color: p.danger, flex: 1 }}>{error()}</Text>
            <If when={!state()}><Btn p={p} label="重试" onPress={() => void run({ action: "list" })} /></If>
          </View>
        </If>
        <If when={editing() !== null}>
          <View style={{ gap: GAP.group }}>
            <View style={row}>
              <Text style={{ ...title, flex: 1 }}>{editing() ? "编辑记忆" : "新增记忆"}</Text>
              <Text style={{ ...hint, color: invalid() && content() ? p.danger : p.graphite }}>{Array.from(content().trim()).length} / 400</Text>
            </View>
            <Input accessibilityLabel="记忆内容" value={content()} placeholder="例如：这个项目用 pnpm 运行测试" readonly={busy()}
              style={inputStyle(p)} onChange={({ value }) => content.set(value)} />
            <View style={{ ...row, flexWrap: "wrap", columnGap: GAP.block }}>
              <View style={row}>
                <Text style={hint}>全局共享</Text>
                <Toggle p={p} label="全局共享" checked={global()} disabled={!scope() || busy()} onChange={next => global.set(next)} />
              </View>
              <View style={row}>
                <Text style={hint}>优先带入</Text>
                <Toggle p={p} label="优先带入" checked={pinned()} disabled={busy()} onChange={next => pinned.set(next)} />
              </View>
              <View style={row}>
                <Text style={hint}>7 天后过期</Text>
                <Toggle p={p} label="7 天后过期" checked={temporary()} disabled={busy()} onChange={next => temporary.set(next)} />
              </View>
            </View>
            <View style={row}>
              <Text style={{ ...hint, flex: 1 }}>{global() ? "所有项目可用" : `仅限 ${project(scope())}`} · {pinned() ? "不要求关键词匹配" : "按关键词匹配"}</Text>
              <Btn p={p} label="取消" disabled={busy()} onPress={() => { editing.set(null); error.set(""); }} />
              <Btn p={p} label="保存记忆" tone="primary" disabled={busy() || invalid()} onPress={() => void run({
                action: "save", id: editing() || undefined, project: global() ? "" : scope(), content: content(), pinned: pinned(), temporary: temporary(),
              })} />
            </View>
          </View>
        </If>
        <If when={editing() === null && !!state()}>
          <View style={{ gap: GAP.group }}>
            <View style={row}>
              <Text style={title}>已保存 · {matches().length}</Text>
              <Input accessibilityLabel="搜索记忆" value={query()} placeholder="搜索内容或项目" style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
                onChange={({ value }) => { query.set(value); confirm.set(null); }} />
              <Btn p={p} icon={Plus} label="新增记忆" tone="primary" disabled={busy()} onPress={() => edit()} />
            </View>
            <If when={!matches().length}>
              <Text style={hint}>{query().trim() ? "没有匹配的记忆" : "还没有记忆。可以手动添加，或开启自动记忆后在聊天中说“记住：这个项目用 pnpm”。"}</Text>
            </If>
            <Each of={matches()} key={item => item.id}>
              {(item, index) => (
                <View style={{ ...row, paddingVertical: SPACE.sm, borderTopWidth: index() ? 1 : 0, borderTopColor: p.hairline }}>
                  <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                    <Text style={{ ...hint, color: p.charcoal, fontSize: TYPE.control }}>{item().content}</Text>
                    <Text style={hint}>{describe(item())}</Text>
                  </View>
                  <If when={confirm() !== item().id}>
                    <Btn p={p} small label="编辑" disabled={busy()} onPress={() => edit(item())} />
                    <Btn p={p} small label="删除" tone="ghost" disabled={busy()} onPress={() => confirm.set(item().id)} />
                  </If>
                  <If when={confirm() === item().id}>
                    <Btn p={p} small label="取消" disabled={busy()} onPress={() => confirm.set(null)} />
                    <Btn p={p} small label="确认删除" tone="danger" disabled={busy()} onPress={() => void run({ action: "delete", id: item().id })} />
                  </If>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>
    </Scroll>
  );
}
