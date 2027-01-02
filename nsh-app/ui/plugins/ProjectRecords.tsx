import { computed, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { ChevronRight, Plus, Trash2 } from "nsh-icon-lucide";
import type { PluginRecord } from "../api";
import { tr } from "../i18n";
import { Icon } from "../icon";
import { Btn, inputStyle, multilineInputStyle } from "../SettingsControls";
import { GAP, RADIUS, SPACE, TYPE, type Palette } from "../theme";
import type { Workbench } from "../workbench";
import type { PluginSurface } from "./actions";
import { createRecords, RECORD_LIMIT, validRecord } from "./records";
import { preference } from "./registry";

type Props = { wb: Workbench; p: Palette; surface: PluginSurface; collection: string };

export function ProjectRecords(props: Props) {
  const project = () => props.wb.selectedProject();
  return <View style={{ gap: GAP.group }}>
    <If when={!project()}><Text style={{ fontSize: TYPE.control, color: props.p.graphite }}>{tr("请先选择项目。")}</Text></If>
    <Each of={project() ? [project()!] : []} key={item => item.id}>
      {item => <Collection {...props} projectId={item().id} />}
    </Each>
  </View>;
}

function Collection(props: Props & { projectId: string }) {
  const { wb, p, surface, collection, projectId } = props;
  const { plugin } = surface;
  const active = () => wb.selectedProject()?.id === projectId && wb.plugins.extensions.surface()?.page === surface.page &&
    wb.plugins.catalog().plugins.includes(plugin) && preference(plugin, wb.plugins.profiles.effective()).enabled;
  const data = createRecords(wb.api, { projectId, collection, pluginId: plugin.id }, active);
  const search = signal("");
  const draft = signal<PluginRecord | null>(null);
  const confirm = signal(false);
  const rows = () => data.snapshot()?.items ?? [];
  const visible = computed(() => {
    const q = search().trim().toLowerCase();
    return q ? rows().filter(item => item.title.toLowerCase().includes(q) || item.body.toLowerCase().includes(q)) : rows();
  });
  const edit = (item: PluginRecord | null) => {
    if (data.busy()) return;
    confirm.set(false);
    draft.set(item);
  };
  const save = async () => {
    const item = draft();
    if (item && await data.save(item)) { search.set(""); edit(null); }
  };
  const remove = async () => {
    const id = draft()?.id;
    if (confirm() && id && await data.remove(id)) edit(null);
  };
  const reload = async () => { if (await data.load()) edit(null); };
  const hint = { color: p.graphite, fontSize: TYPE.caption } as const;
  const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
  void data.load();
  return <View testID="project-records" style={{ gap: GAP.group }}>
    <View style={row}>
      <Text style={{ ...hint, flex: 1, numberOfLines: 1, textOverflow: "ellipsis" }}>{tr("当前项目：%{name}", { name: wb.selectedProject()?.name ?? "" })}</Text>
      <Text style={hint}>{data.busy() ? tr("处理中…") : `${rows().length} / ${RECORD_LIMIT}`}</Text>
    </View>
    <If when={!!data.error()}>
      <View style={{ gap: GAP.related }}>
        <Text style={{ color: p.danger, fontSize: TYPE.control }}>{tr(data.error())}</Text>
        <View style={row}><Btn p={p} label={draft() ? "放弃编辑并重新加载" : "重新加载"} onPress={() => void reload()} /></View>
      </View>
    </If>
    <If when={!!data.snapshot() && !draft()}>
      {() => <View style={{ gap: GAP.related }}>
        <View style={row}>
          <Input testID="records-search" accessibilityLabel={tr("搜索记录")} placeholder={tr("搜索标题或正文")} value={search()}
            onChange={({ value }) => search.set(value)} style={{ ...inputStyle(p), flex: 1, minWidth: 0 }} />
          <Btn p={p} icon={Plus} tone="primary" label="新增" accessibilityLabel="新增记录" disabled={rows().length >= RECORD_LIMIT || data.busy()}
            onPress={() => edit({ id: "", title: "", body: "" })} />
        </View>
        <If when={!visible().length}>
          <Text style={{ ...hint, paddingVertical: SPACE.md }}>{tr(rows().length ? "没有匹配的内容" : "此项目还没有记录。点击新增开始记录。")}</Text>
        </If>
        <Each of={visible()} key={item => item.id}>
          {item => <View accessible focusable role="button" accessibilityLabel={tr("编辑记录：%{title}", { title: item().title })}
            onPress={() => edit(item())} hoverStyle={{ backgroundColor: p.ashHover }} activeStyle={{ backgroundColor: p.ashActive }}
            style={{ ...row, padding: SPACE.md, borderRadius: RADIUS.control, backgroundColor: p.paper, borderColor: p.hairline, borderWidth: 1 }}>
            <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
              <Text style={{ fontSize: TYPE.body, color: p.ink, fontWeight: 600, numberOfLines: 1, textOverflow: "ellipsis" }}>{item().title}</Text>
              <If when={!!item().body}><Text style={{ ...hint, numberOfLines: 2, textOverflow: "ellipsis" }}>{item().body}</Text></If>
            </View>
            <Icon icon={ChevronRight} size={TYPE.body} style={{ color: p.graphite }} />
          </View>}
        </Each>
      </View>}
    </If>
    <If when={!!draft()}>
      {() => <View style={{ gap: GAP.related }}>
        <Text style={hint}>{tr("标题")}</Text>
        <Input testID="record-title" accessibilityLabel={tr("记录标题")} placeholder={tr("必填，最多 80 字符")} value={draft()?.title ?? ""}
          onChange={({ value }) => { if (draft() && !data.busy()) draft.set({ ...draft()!, title: value }); }} style={inputStyle(p)} />
        <Text style={hint}>{tr("正文")}</Text>
        <Input testID="record-body" multiline accessibilityLabel={tr("记录正文")} placeholder={tr("可选，最多 4096 字符")} value={draft()?.body ?? ""}
          onChange={({ value }) => { if (draft() && !data.busy()) draft.set({ ...draft()!, body: value.replace(/\r\n?/g, "\n") }); }} style={multilineInputStyle(p, 6)} />
        <If when={!!draft()?.title && !validRecord(draft()!)}><Text style={{ ...hint, color: p.danger }}>{tr("请检查标题、正文长度及特殊字符。")}</Text></If>
        <If when={!confirm()}>
          <View style={row}>
            <Btn p={p} label="保存" accessibilityLabel="保存记录" tone="primary" disabled={data.busy() || !draft() || !validRecord(draft()!)} onPress={() => void save()} />
            <Btn p={p} label="取消" disabled={data.busy()} onPress={() => edit(null)} />
            <View style={{ flex: 1 }} />
            <If when={!!draft()?.id}><Btn p={p} icon={Trash2} label="删除" accessibilityLabel="删除记录" tone="danger" disabled={data.busy()} onPress={() => confirm.set(true)} /></If>
          </View>
        </If>
        <If when={confirm()}>
          <Text style={{ ...hint, color: p.danger }}>{tr("删除这条记录？此操作无法撤销。")}</Text>
          <View style={row}>
            <Btn p={p} label="确认删除记录" tone="danger" disabled={data.busy()} onPress={() => void remove()} />
            <Btn p={p} label="取消" disabled={data.busy()} onPress={() => confirm.set(false)} />
          </View>
        </If>
      </View>}
    </If>
  </View>;
}
