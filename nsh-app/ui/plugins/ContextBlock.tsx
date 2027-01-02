import { computed, signal, Text, View } from "nsh";
import { tr } from "../i18n";
import { Btn } from "../SettingsControls";
import { GAP, SPACE, TYPE, type Palette } from "../theme";
import type { Workbench } from "../workbench";
import type { PluginSurface } from "./actions";
import type { ContextField } from "./contributions";
import { preference } from "./registry";

type Props = { wb: Workbench; p: Palette; surface: PluginSurface; fields: ContextField[] };

export function contextSelection(project: { id: string } | null, session: { id: string; projectId: string } | null,
  selectedProjectId: string | null, selectedSessionId: string | null) {
  const projectId = project && project.id === selectedProjectId ? project.id : null;
  const sessionId = session && projectId && session.projectId === projectId && session.id === selectedSessionId ? session.id : null;
  return { projectId, sessionId };
}

export function ContextBlock(props: Props) {
  const { wb, p, surface, fields } = props;
  const host = wb.plugins;
  const scope = computed(() => {
    const current = host.extensions.surface();
    if (current?.page !== surface.page || current.mode !== surface.mode || !host.catalog().plugins.includes(surface.plugin) ||
        !preference(surface.plugin, host.profiles.effective()).enabled) return null;
    const { projectId, sessionId } = contextSelection(wb.selectedProject(), wb.selectedSession(), wb.selectedProjectId(), wb.selectedSessionId());
    return { projectId, sessionId, key: JSON.stringify([projectId, sessionId, wb.selectedSessionId(), wb.view()]) };
  });
  // Keep grants inside keyed rows: A → B → A must not revive A's permissions.
  const rows = computed(() => {
    const s = scope();
    return !s ? [] : fields.map(field => ({ field, key: s.key, available: !!(field === "project.name" ? s.projectId : s.sessionId) }));
  });
  return (
    <View testID="plugin-context" style={{ gap: GAP.related }}>
      <Text style={{ color: p.graphite, fontSize: TYPE.caption }}>{tr("仅在本页显示，切换项目或会话后自动隐藏。")}</Text>
      <Each of={rows()} key={row => `${row.key}:${row.field}`}>
        {row => {
          const { field, key, available } = row();
          const project = field === "project.name";
          const shown = signal(false);
          const allowed = () => available && shown() && scope()?.key === key;
          const toggle = () => { if (available && scope()?.key === key) shown.set(!shown()); };
          const value = () => {
            if (!allowed()) return "";
            const text = project ? wb.selectedProject()?.name : wb.selectedSession()?.title;
            return text?.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, " ").trim() || tr("未命名");
          };
          return (
            <View style={{ gap: GAP.tight, paddingVertical: SPACE.sm, borderBottomWidth: 1, borderBottomColor: p.hairline }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                <Text style={{ flex: 1, color: p.ink, fontSize: TYPE.control, fontWeight: 500 }}>{tr(project ? "项目名称" : "会话标题")}</Text>
                <If when={available && !allowed()}>
                  {() => <Btn p={p} small label="本次显示" accessibilityLabel={project ? "本次显示项目名称" : "本次显示会话标题"} onPress={toggle} />}
                </If>
                <If when={allowed()}>
                  {() => <Btn p={p} small tone="ghost" label="隐藏" accessibilityLabel={project ? "隐藏项目名称" : "隐藏会话标题"} onPress={toggle} />}
                </If>
              </View>
              <If when={!available}><Text style={{ color: p.slate, fontSize: TYPE.caption }}>{tr(project ? "请先选择项目。" : "请先打开此项目的会话。")}</Text></If>
              <If when={allowed()}>
                {() => <Text testID={`context-${field}`} style={{ color: p.inkStrong, fontSize: TYPE.body, numberOfLines: 3, textOverflow: "ellipsis" }}>{value()}</Text>}
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
