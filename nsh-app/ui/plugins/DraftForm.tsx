import { computed, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr } from "../i18n";
import { Btn, inputStyle, multilineInputStyle } from "../SettingsControls";
import { GAP, RADIUS, SPACE, TYPE, type Palette } from "../theme";
import type { Workbench } from "../workbench";
import type { PluginSurface } from "./actions";
import { validFormValue, type PluginForm } from "./contributions";
import { appendPluginForm, composePluginForm, formPrefix, formTargetReady, pluginFormScope } from "./forms";
import { PluginChoice } from "./PluginChoice";
import type { FieldValues } from "./pluginValues";

type Props = { wb: Workbench; p: Palette; surface: PluginSurface; form: PluginForm };

export function DraftForm(props: Props) {
  const scope = computed(() => pluginFormScope(props.wb));
  return <Each of={[scope()]} key={key => key}>{key => <Editor {...props} scope={key()} />}</Each>;
}

function Editor(props: Props & { scope: string }) {
  const { wb, p, surface, form, scope } = props;
  const values = signal<FieldValues>(Object.fromEntries(form.fields.map(field => [field.id, field.default])));
  const busy = signal(false);
  const update = (id: string, value: string | boolean) => {
    if (!busy()) values.set({ ...values(), [id]: value });
  };
  const prefix = formPrefix(surface, form);
  const preview = computed(() => prefix && composePluginForm(prefix, form, values()));
  const ready = computed(() => formTargetReady(wb));
  const submit = async () => {
    if (!ready() || !preview() || busy()) return;
    busy.set(true);
    try {
      if (!await appendPluginForm(wb, surface, form, scope, values())) wb.showToast(tr("目标已变化，请重新打开表单。"), "danger");
    } finally { busy.set(false); }
  };
  const hint = { color: p.graphite, fontSize: TYPE.caption };
  return <View testID="plugin-draft-form" style={{ gap: GAP.group }}>
    <View style={{ gap: GAP.tight }}>
      <Text style={{ color: p.ink, fontSize: TYPE.body, fontWeight: 600 }}>{form.title}</Text>
      <Text style={hint}>{tr("离开表单或切换会话后，未追加的内容会清空。")}</Text>
    </View>
    <Each of={form.fields} key={item => item.id}>{get => {
      const item = get();
      const value = () => values()[item.id];
      if (item.type !== "text") return <PluginChoice p={p} item={item} value={value} update={update} disabled={busy()} />;
      const text = () => String(value());
      return <View style={{ gap: GAP.tight }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
          <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.control, color: p.ink }}>{item.label}{item.required ? tr("（必填）") : ""}</Text>
          <Text style={{ ...hint, color: validFormValue(item, text()) ? p.graphite : p.danger }}>{text().length} / {item.maxLength}</Text>
        </View>
        <Input accessibilityLabel={item.label} value={text()} multiline={item.multiline}
          onChange={({ value }) => update(item.id, value.replace(/\r\n?/g, "\n"))}
          style={item.multiline ? multilineInputStyle(p) : inputStyle(p)} />
        <If when={!validFormValue(item, text())}><Text style={{ ...hint, color: p.danger }}>{tr("请检查长度、换行或特殊字符。")}</Text></If>
      </View>;
    }}</Each>
    <View style={{ gap: GAP.related, padding: SPACE.md, borderRadius: RADIUS.control, backgroundColor: p.ash }}>
      <Text style={{ color: p.ink, fontSize: TYPE.control, fontWeight: 600 }}>{tr("草稿预览")}</Text>
      <Text testID="plugin-form-preview" style={{ color: p.charcoal, fontSize: TYPE.control, lineHeight: TYPE.heading }}>{preview() ?? tr("请先填写必填项并检查输入。")}</Text>
    </View>
    <If when={!ready()}><Text style={hint}>{tr("请选择可用的项目或可编辑的会话。")}</Text></If>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related, alignItems: "center" }}>
      <Btn p={p} label="追加到草稿" tone="primary" disabled={!ready() || !preview() || busy()} onPress={() => void submit()} />
      <Text style={hint}>{tr("不会自动发送")}</Text>
    </View>
  </View>;
}
