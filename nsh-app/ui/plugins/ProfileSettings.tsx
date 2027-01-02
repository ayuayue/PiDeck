import { copyProfile } from "./profiles";
import { orderSidebar } from "./actions";
import { computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Btn, inputStyle } from "../SettingsControls";
import type { ProfileContent, ProfileTabs, WorkspaceProfileItem } from "./profiles";
import { Toggle } from "../SettingsToggle";
import { ArrowDown, ArrowUp, Check, Plus, Save, Trash2 } from "nsh-icon-lucide";
import { tr } from "../i18n";
import { Icon } from "../icon";
import { CONTROL, GAP, RADIUS, SPACE, TYPE, type Palette } from "../theme";
import type { Workbench } from "../workbench";

export function ProfileSettings(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const profiles = wb.plugins.profiles;
  const newName = signal("");
  const editing = signal<WorkspaceProfileItem | null>(profiles.current().builtin ? null : copyProfile(profiles.current()));
  const deleteConfirm = signal(false);
  const panel = { padding: SPACE.lg, gap: GAP.group, borderWidth: 1, borderRadius: RADIUS.panel, borderColor: p.hairline, backgroundColor: p.paper } as const;
  const beginEdit = (item = profiles.current()) => {
    deleteConfirm.set(false);
    editing.set(copyProfile(item));
  };
  const change = (patch: Partial<WorkspaceProfileItem>) => {
    const item = editing();
    if (item) editing.set({ ...item, ...patch });
  };
  const save = async () => {
    const item = editing();
    if (item) {
      if (await profiles.update(item)) {
        profiles.select(item.id, wb.drawerOpen);
        beginEdit(profiles.current());
      } else if (!wb.plugins.error()) wb.plugins.error.set(tr("预设名称或布局无效"));
    }
  };
  const create = async () => {
    const id = await profiles.create(newName());
    if (id) {
      newName.set("");
      const item = profiles.get(id);
      if (item) { profiles.select(id, wb.drawerOpen); beginEdit(item); }
    } else if (!wb.plugins.error()) wb.plugins.error.set(tr("预设名称无效或已存在，或已达到数量上限"));
  };
  const option = (label: string, selected: () => boolean, onPress: () => void) => (
    <View role="button" accessible focusable accessibilityLabel={tr(label)} accessibilityState={{ selected: selected() }} onPress={onPress}
      style={{ paddingHorizontal: SPACE.md, height: CONTROL.md, justifyContent: "center", borderRadius: RADIUS.control, borderWidth: 1,
        borderColor: selected() ? p.brandBorder : p.hairlineStrong, backgroundColor: selected() ? p.brandSoft : p.paper }} hoverStyle={{ borderColor: p.brand }}>
      <Text style={{ fontSize: TYPE.caption, fontWeight: selected() ? 600 : 400, color: p.ink }}>{tr(label)}</Text>
    </View>
  );
  return (
    <View testID="workspace-profiles" style={{ flex: 1, minHeight: 0, gap: GAP.group }}>
      <View style={{ gap: GAP.tight }}>
        <Text style={{ fontSize: TYPE.title, fontWeight: 600, color: p.inkStrong }}>{tr("工作区预设")}</Text>
        <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: p.slate }}>{tr("切换只预览布局；保存自定义预设后可在重启时恢复。")}</Text>
      </View>
      <Scroll testID="workspace-profile-scroll" style={{ flex: 1, minHeight: 0 }}>
        <View style={{ gap: GAP.group, paddingBottom: SPACE.xl }}>
          <Each of={profiles.all()} key={choice => choice.id + ":" + choice.name}>
            {choice => {
              const item = choice();
              const active = () => profiles.current().id === item.id;
              const name = () => item.builtin ? tr(item.name) : item.name;
              return (
                <View role="button" accessible focusable accessibilityLabel={tr("工作区预设：%{name}", { name: name() })}
                  accessibilityState={{ selected: active() }} onPress={() => { profiles.select(item.id, wb.drawerOpen); beginEdit(profiles.current()); }}
                  style={{ ...panel, flexDirection: "row", alignItems: "center", minHeight: CONTROL.lg + SPACE.md * 2,
                    borderColor: active() ? p.brandBorder : p.hairline, backgroundColor: active() ? p.brandSoft : p.paper }}
                  hoverStyle={{ borderColor: p.brand }} focusVisibleStyle={{ borderColor: p.brand }}>
                  <View style={{ flex: 1, gap: GAP.tight }}>
                    <Text style={{ fontSize: TYPE.body, fontWeight: 600, color: p.ink }}>{name()}</Text>
                    <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: p.graphite }}>{tr(item.description)}</Text>
                  </View>
                  <If when={active()}><Icon icon={Check} size={TYPE.title} style={{ color: p.brand }} /></If>
                </View>
              );
            }}
          </Each>
          <If when={profiles.current().builtin && profiles.current().id !== "default" && profiles.local().length > 0}>
            {() => <View style={{ ...panel, gap: GAP.related }}>
              <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong }}>{tr("本地插件组合")}</Text>
              <Each of={profiles.local()} key={plugin => plugin.id + ":" + plugin.name}>{plugin => {
                const item = plugin();
                return <View style={{ minHeight: CONTROL.md, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
                  <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.caption, color: p.ink }}>{item.name}</Text>
                  <Toggle p={p} checked={profiles.included(item.id)} label={tr("在预设中使用%{name}", { name: item.name })}
                    onChange={on => void profiles.include(item.id, on)} />
                </View>;
              }}</Each>
            </View>}
          </If>
          <View style={{ minHeight: CONTROL.md, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
            <Text style={{ flex: 1, fontSize: TYPE.caption, color: p.ink }}>{tr("启动时恢复当前预设")}</Text>
            <Toggle p={p} disabled={profiles.current().id === "default" && profiles.persisted().startup === "default"} checked={profiles.persisted().startup === profiles.current().id} label={tr("启动时恢复当前预设")}
              onChange={checked => { if (checked) void profiles.setStartup(profiles.current().id); else if (profiles.persisted().startup === profiles.current().id) void profiles.setStartup("default"); }} />
          </View>
          <View style={{ ...panel, gap: GAP.related }}>
            <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong }}>{tr("新建自定义预设")}</Text>
            <View style={{ flexDirection: "row", gap: GAP.related }}>
              <Input value={newName()} onChange={({ value }) => newName.set(value)} placeholder={tr("预设名称（最多 32 字符）")} accessibilityLabel={tr("预设名称")} style={{ ...inputStyle(p), flex: 1 }} />
              <View role="button" accessible focusable accessibilityLabel={tr("创建预设")} onPress={() => void create()}
                style={{ height: CONTROL.md, paddingHorizontal: SPACE.md, gap: GAP.tight, flexDirection: "row", alignItems: "center", borderRadius: RADIUS.control, backgroundColor: p.brand }}>
                <Icon icon={Plus} size={TYPE.control} style={{ color: p.onBrand }} /><Text style={{ color: p.onBrand, fontSize: TYPE.caption }}>{tr("创建")}</Text>
              </View>
            </View>
          </View>
          <If when={!profiles.current().builtin}>
            {() => {
              const draft = () => editing() ?? profiles.current();
              const entries = computed(() => {
                const muted = new Set(draft().muted);
                return orderSidebar(wb.plugins.extensions.sidebarCandidates().filter(c => !muted.has(c.plugin.id)), draft().sidebarOrder);
              });
              const move = (key: string, delta: -1 | 1) => {
                const ids = entries().map(c => c.key);
                const from = ids.indexOf(key), to = from + delta;
                if (from < 0 || to < 0 || to >= ids.length) return;
                [ids[from], ids[to]] = [ids[to], ids[from]];
                const active = new Set(ids);
                const rest = (draft().sidebarOrder ?? []).filter(id => !active.has(id));
                change({ sidebarOrder: [...ids, ...rest].slice(0, 64 * 32) });
              };
              const setContent = (content: ProfileContent) => change({ content });
              const setTabs = (tabs: ProfileTabs) => change({ tabs });
              return <View style={{ ...panel, gap: GAP.related }}>
                <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong }}>{tr("编辑当前预设")}</Text>
                <Input value={draft().name} onChange={({ value }) => change({ name: value })} accessibilityLabel={tr("当前预设名称")} style={inputStyle(p)} />
                <View style={{ minHeight: CONTROL.md, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
                  <Text style={{ flex: 1, fontSize: TYPE.caption, color: p.ink }}>{tr("显示项目侧栏")}</Text>
                  <Toggle p={p} checked={draft().sidebar} label={tr("显示项目侧栏")} onChange={sidebar => change({ sidebar })} />
                </View>
                <View style={{ minHeight: CONTROL.md, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
                  <Text style={{ flex: 1, fontSize: TYPE.caption, color: p.ink }}>{tr("显示右侧抽屉")}</Text>
                  <Toggle p={p} checked={draft().drawer} label={tr("显示右侧抽屉")} onChange={drawer => change({ drawer })} />
                </View>
                <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr("会话宽度")}</Text>
                <View style={{ flexDirection: "row", gap: GAP.tight }}>{option("标准", () => draft().content === "standard", () => setContent("standard"))}{option("宽阅读区", () => draft().content === "wide", () => setContent("wide"))}{option("铺满", () => draft().content === "full", () => setContent("full"))}</View>
                <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr("标签宽度")}</Text>
                <View style={{ flexDirection: "row", gap: GAP.tight }}>{option("标准", () => draft().tabs === "standard", () => setTabs("standard"))}{option("紧凑", () => draft().tabs === "compact", () => setTabs("compact"))}{option("宽松", () => draft().tabs === "wide", () => setTabs("wide"))}</View>
                <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr(profiles.local().length ? "本地插件组合" : "启用本地工作台插件后，可在预设中组合。")}</Text>
                <Each of={profiles.local()} key={plugin => plugin.id + ":" + plugin.name}>{plugin => {
                  const item = plugin();
                  const included = () => !draft().muted.includes(item.id);
                  return <View style={{ minHeight: CONTROL.md, flexDirection: "row", alignItems: "center", gap: GAP.group }}>
                    <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.control, color: p.ink }}>{item.name} · {item.id}</Text>
                    <Toggle p={p} checked={included()} label={tr("在预设中使用%{name}", { name: item.name })}
                      onChange={on => change({ muted: on ? draft().muted.filter(id => id !== item.id) : [...draft().muted, item.id] })} />
                  </View>;
                }}</Each>
                <If when={entries().length > 0}>
                  {() => <View style={{ gap: GAP.related, paddingTop: SPACE.sm }}>
                    <Text style={{ fontSize: TYPE.control, color: p.ink, fontWeight: 600 }}>{tr("侧栏插件入口")}</Text>
                    <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr("隐藏按钮不影响其他入口。保存预设后生效。")}</Text>
                    <Each of={entries()} key={entry => entry.key + ":" + entry.title + ":" + entry.pluginName}>
                      {entry => {
                        const { key, title, pluginName } = entry();
                        const index = () => entries().findIndex(c => c.key === key);
                        const hidden = () => draft().sidebarHidden ?? [];
                        return <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, minHeight: CONTROL.md }}>
                          <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.control, color: p.ink }}>{title} · {pluginName}</Text>
                          <If when={entries().length > 1}>
                            <Btn p={p} small icon={ArrowUp} label="上移" accessibilityLabel={tr("上移侧栏入口：%{name}", { name: title })}
                              disabled={index() <= 0} onPress={() => move(key, -1)} />
                            <Btn p={p} small icon={ArrowDown} label="下移" accessibilityLabel={tr("下移侧栏入口：%{name}", { name: title })}
                              disabled={index() >= entries().length - 1} onPress={() => move(key, 1)} />
                          </If>
                          <Toggle p={p} checked={!hidden().includes(key)} label={tr("显示侧栏入口：%{name}", { name: title })}
                            onChange={on => change({ sidebarHidden: on ? hidden().filter(id => id !== key) : [...hidden(), key] })} />
                        </View>;
                      }}
                    </Each>
                  </View>}
                </If>
                <View style={{ flexDirection: "row", gap: GAP.related }}>
                  <View role="button" accessible focusable accessibilityLabel={tr("保存预设")} onPress={() => void save()}
                    style={{ height: CONTROL.md, paddingHorizontal: SPACE.md, gap: GAP.tight, flexDirection: "row", alignItems: "center", borderRadius: RADIUS.control, backgroundColor: p.brand }}>
                    <Icon icon={Save} size={TYPE.control} style={{ color: p.onBrand }} /><Text style={{ color: p.onBrand, fontSize: TYPE.caption }}>{tr("保存预设")}</Text>
                  </View>
                  <View role="button" accessible focusable accessibilityLabel={tr("删除预设")} onPress={() => deleteConfirm.set(true)}>
                    <Icon icon={Trash2} size={TYPE.control} style={{ color: p.danger }} />
                  </View>
                </View>
                <If when={deleteConfirm()}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                    <Text style={{ flex: 1, fontSize: TYPE.caption, color: p.danger }}>{tr("确认删除此工作区预设？")}</Text>
                    <View role="button" accessible focusable accessibilityLabel={tr("确认删除预设")}
                      onPress={() => { deleteConfirm.set(false); void profiles.remove(profiles.current().id, wb.drawerOpen); }}
                      style={{ height: CONTROL.md, paddingHorizontal: SPACE.md, alignItems: "center", justifyContent: "center", borderRadius: RADIUS.control, backgroundColor: p.danger }}>
                      <Text style={{ color: p.paper, fontSize: TYPE.caption }}>{tr("确认删除预设")}</Text>
                    </View>
                    <View role="button" accessible focusable accessibilityLabel={tr("取消")}
                      onPress={() => deleteConfirm.set(false)} style={{ height: CONTROL.md, paddingHorizontal: SPACE.md, alignItems: "center", justifyContent: "center", borderRadius: RADIUS.control, backgroundColor: p.ash }}>
                      <Text style={{ color: p.ink, fontSize: TYPE.caption }}>{tr("取消")}</Text>
                    </View>
                  </View>
                </If>
              </View>;
            }}
          </If>
        </View>
      </Scroll>
    </View>
  );
}
