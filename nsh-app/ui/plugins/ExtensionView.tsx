import { computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { ArrowLeft, ChevronRight } from "nsh-icon-lucide";
import { tr } from "../i18n";
import { Icon } from "../icon";
import { Btn, inputStyle } from "../SettingsControls";
import { CONTROL, GAP, LAYOUT, RADIUS, SPACE, TYPE, type Palette } from "../theme";
import type { Workbench } from "../workbench";
import { runPluginAction, type PluginSurface } from "./actions";
import { ProjectRecords } from "./ProjectRecords";
import { ContextBlock } from "./ContextBlock";
import { DraftForm } from "./DraftForm";

export function ExtensionView(props: { wb: Workbench; p: Palette }) {
  const open = props.wb.plugins.extensions.surface;
  return (
    <Each of={open() ? [open()!] : []} key={s => `${s.mode}:${s.plugin.id}:${s.page.id}`}>
      {s => <Page wb={props.wb} p={props.p} surface={s()} />}
    </Each>
  );
}

function Page(props: { wb: Workbench; p: Palette; surface: PluginSurface }) {
  const { plugin, page, mode } = props.surface;
  const { wb, p } = props;
  const panel = mode === "panel";
  const search = signal("");
  const records = page.content.find(block => block.type === "records");
  const context = page.content.find(block => block.type === "context");
  const form = page.content.find(block => block.type === "form");
  const rows = page.content.filter(block => block.type !== "records" && block.type !== "context" && block.type !== "form").map((block, index) => {
    if (block.type !== "button") return { index, type: block.type, text: block.text, command: null };
    const command = plugin.contributes!.commands.find(c => c.id === block.command)!;
    return { index, type: block.type, text: command.title, command };
  });
  const visible = computed(() => {
    const q = search().trim().toLowerCase();
    return q ? rows.filter(row => row.text.toLowerCase().includes(q)) : rows;
  });
  return (
    <View testID={`extension-${mode}`} style={{ flex: 1, minHeight: 0, backgroundColor: panel ? p.canvasRaised : p.canvas }}>
      <View style={{ height: LAYOUT.workspaceTabsHeight, flexDirection: "row", alignItems: "center", gap: GAP.related,
        paddingHorizontal: SPACE.md, borderBottomWidth: 1, borderBottomColor: p.hairline }}>
        <Btn p={p} tone="ghost" icon={ArrowLeft} label="返回" accessibilityLabel="返回工作台" onPress={() => wb.plugins.extensions.close()} />
        <Text style={{ flex: 1, fontSize: TYPE.caption, color: p.graphite, numberOfLines: 1, textOverflow: "ellipsis" }}>{plugin.name} · {plugin.id}</Text>
      </View>
      <Scroll testID="extension-scroll" style={{ flex: 1, minHeight: 0 }}>
        <View style={{ alignSelf: "center", width: "100%", maxWidth: LAYOUT.contentMax, padding: panel ? SPACE.md : SPACE.xl, gap: GAP.group }}>
          <Text style={{ fontSize: panel ? TYPE.title : TYPE.heading, fontWeight: 600, color: p.inkStrong }}>{page.title}</Text>
          {context ? <ContextBlock wb={wb} p={p} surface={props.surface} fields={context.fields} /> : null}
          <If when={rows.length > 1}>
            {() => <Input testID="plugin-filter" value={search()} onChange={({ value }) => search.set(value)}
              placeholder={tr("筛选页面内容")} style={inputStyle(p)} />}
          </If>
          <If when={!visible().length && rows.length > 0}><Text style={{ fontSize: TYPE.control, color: p.graphite }}>{tr("没有匹配的内容")}</Text></If>
          <Each of={visible()} key={row => row.index}>
            {get => {
              const { command, type, text } = get();
              if (!command) return <Text style={{ color: type === "heading" ? p.ink : p.slate, fontSize: TYPE.control,
                fontWeight: type === "heading" ? 600 : 400, lineHeight: TYPE.heading }}>{text}</Text>;
              return (
                <View accessible focusable role="button" accessibilityLabel={text}
                  onPress={() => void runPluginAction(wb, `${plugin.id}:${command.id}`)}
                  style={{ minHeight: CONTROL.lg, padding: SPACE.md, gap: GAP.related, flexDirection: "row", alignItems: "center",
                    borderRadius: RADIUS.control, backgroundColor: p.ash }} hoverStyle={{ backgroundColor: p.ashHover }} activeStyle={{ backgroundColor: p.ashActive }}>
                  <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                    <Text style={{ fontSize: TYPE.body, fontWeight: 500, color: p.ink }}>{text}</Text>
                    {command.action.type === "composer.insert" ? <Text style={{ fontSize: TYPE.caption, color: p.slate }}>{command.action.text}</Text> : null}
                  </View>
                  <Icon icon={ChevronRight} size={TYPE.body} style={{ color: p.graphite }} />
                </View>
              );
            }}
          </Each>
          {form ? <DraftForm wb={wb} p={p} surface={props.surface} form={form} /> : null}
          {records ? <ProjectRecords wb={wb} p={p} surface={props.surface} collection={records.collection} /> : null}
        </View>
      </Scroll>
    </View>
  );
}
