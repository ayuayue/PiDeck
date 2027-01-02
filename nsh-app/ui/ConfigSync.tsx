import { openUrl, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { ChevronDown, ChevronRight } from "nsh-icon-lucide";
import type { ConfigSyncReply, ConfigSyncRequest } from "./api";
import { tr } from "./i18n";
import { Icon } from "./icon";
import { Card, inputStyle } from "./SettingsControls";
import { Toggle } from "./SettingsToggle";
import { CONTROL, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { tip } from "./widgets";
import type { Workbench } from "./workbench";

type Action = ConfigSyncRequest["action"];
const modes = [["push", "上传到 GitHub"], ["pull", "从 GitHub 拉取"], ["export", "本地导出"], ["import", "本地导入"]] as const;
const scopes = [["providers", "供应商"], ["auth", "凭证"], ["preferences", "偏好（语言和主题）"]] as const;
const all = { providers: true, auth: true, preferences: true };
const row = { flexDirection: "row", alignItems: "center", gap: GAP.related, flexWrap: "wrap" } as const;
const fill = { flex: 1, minWidth: 0 } as const;

function counts(result: ConfigSyncReply) {
  return tr("供应商 %{providers} · 凭证 %{auth}", { providers: result.providers, auth: result.auth }) + (result.preferences ? tr(" · 语言和主题") : "");
}

export function ConfigSync(props: { p: Palette; wb: Workbench }) {
  const { p, wb } = props;
  const expanded = signal(false);
  const mode = signal<Action>("pull");
  const separate = signal(false);
  const token = signal("");
  const password = signal("");
  const repeat = signal("");
  const path = signal("");
  const scope = signal(all);
  const overwrite = signal(false);
  const busy = signal(false);
  const preview = signal<ConfigSyncReply | null>(null);
  const notice = signal("");
  const failure = signal("");
  const local = () => mode() === "export" || mode() === "import";
  const writing = () => mode() === "export" || mode() === "push";
  const plain = () => mode() === "export" && !scope().providers && !scope().auth && scope().preferences && !password();
  const validation = () => {
    if (local() && !Object.values(scope()).some(Boolean)) return tr("请至少选择一项配置。");
    if (writing() && password() && Array.from(password().trim()).length < 8) return tr("密码至少需要 8 个字符。");
    if (writing() && repeat() && password() !== repeat()) return tr("两次输入的密码不一致。");
    return "";
  };
  const valid = () => !validation() && (local() ? !!path() : !!token().trim()) &&
    (local() ? mode() === "import" || plain() || !!password() : !separate() || !!password());

  function invalidate() {
    preview.set(null); overwrite.set(false); notice.set(""); failure.set("");
  }
  function clearSecrets() {
    password.set(""); repeat.set(""); token.set(""); separate.set(false);
  }
  function reset(next: Action) {
    invalidate(); clearSecrets(); path.set(""); scope.set(all); mode.set(next);
  }
  async function createToken() {
    const url = "https://github.com/settings/tokens/new?scopes=gist&description=PiDeck%20Sync";
    try { if ((await openUrl(url)).opened) return; } catch { /* Show manual instructions. */ }
    failure.set(tr("请访问 github.com/settings/tokens/new 并勾选 gist。"));
  }
  async function pick() {
    const action = mode();
    if (busy() || (action !== "export" && action !== "import")) return;
    busy.set(true);
    try {
      const chosen = await wb.api.pickConfigPath(action);
      if (chosen) { invalidate(); path.set(chosen); }
    } catch {
      invalidate(); failure.set(tr("无法打开文件对话框，请重试。"));
    } finally { busy.set(false); }
  }
  async function run() {
    if (busy() || !valid()) return;
    const action = mode();
    const review = preview();
    const replace = !!review?.conflicts.length && overwrite();
    const input: ConfigSyncRequest = {
      action, password: password(),
      ...(local() ? { path: path(), ...scope() } : {
        token: token().trim(), providers: true, auth: true, preferences: false,
      }),
      ...(review ? { revision: review.revision, ...(!writing() ? { overwrite: replace } : {}) } : {}),
    };
    busy.set(true); failure.set(""); notice.set("");
    try {
      const result = await wb.api.configSync(input);
      if (action !== "export" && !review) {
        if (!result.revision) throw new Error(tr("预览已失效，请重试。"));
        preview.set(result);
        return;
      }
      invalidate(); clearSecrets();
      if (action === "export") path.set("");
      const success = action === "export" ? tr("配置已导出") : action === "push" ? tr(review?.remoteExists ? "Gist 快照已更新" : "已创建 Secret Gist") : tr("配置已导入");
      const conflicts = review?.conflicts.length ?? 0;
      notice.set(`${success} · ${writing() ? counts(result) : tr("新增 %{n} 项", { n: result.added.length })}` +
        (!writing() && conflicts ? tr(replace ? " · 已替换 %{n} 项" : " · 已保留本地 %{n} 项", { n: conflicts }) : ""));
      if (!writing()) await wb.reloadSettings({ syncCatalog: input.providers || input.auth });
    } catch (e) {
      invalidate();
      const message = e instanceof Error ? e.message : String(e);
      const sensitive = [input.token, input.password].some(s => s && message.includes(s));
      failure.set(tr("操作失败：%{error}", { error: sensitive ? tr("请检查输入后重试。") : message }));
    } finally { busy.set(false); }
  }

  const label = { fontFamily: FONT_SANS, fontSize: TYPE.control, lineHeight: 18, color: p.charcoal } as const;
  const hint = { ...label, fontSize: TYPE.caption, color: p.graphite } as const;
  const field = { ...inputStyle(p), flex: 1, minWidth: CONTROL.lg * 5 } as const;
  const button = { height: CONTROL.md, paddingHorizontal: SPACE.md, borderWidth: 1, borderColor: p.hairlineStrong,
    borderRadius: RADIUS.control, alignItems: "center", justifyContent: "center" } as const;
  const focus = { borderColor: p.ink };
  const hover = { backgroundColor: p.ashHover };
  const disabled = { opacity: 0.45 };
  const submit = () => mode() === "export" ? tr("导出配置") : !preview() ? tr("预览") : mode() !== "push" ? tr("确认导入")
    : preview()?.remoteExists ? tr("确认替换远端快照") : tr("创建 Gist 并上传");
  return <Card p={p}>
    <Button accessibilityLabel={tr(expanded() ? "收起配置同步与导入导出" : "展开配置同步与导入导出")} disabled={busy()}
      onPress={() => { if (expanded()) reset("pull"); expanded.set(!expanded()); }}
      style={{ ...row, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, borderRadius: RADIUS.control }}
      hoverStyle={hover} focusVisibleStyle={{ backgroundColor: p.ashActive }}>
      <Icon icon={expanded() ? ChevronDown : ChevronRight} size={TYPE.body} style={{ color: p.graphite }} />
      <Text style={{ ...label, ...fill, fontWeight: 600 }}>{tr("配置同步与导入导出")}</Text>
      <Text style={hint}>{tr(expanded() ? "收起" : "GitHub Gist 或本地文件")}</Text>
    </Button>
    <If when={expanded()}>
      {() => <View style={{ paddingHorizontal: SPACE.lg, paddingBottom: SPACE.lg, gap: GAP.group }}>
        <View style={row}>
          {modes.map(([id, name]) => <Button accessibilityLabel={tr(name)} selected={mode() === id} disabled={busy()}
            style={{ ...button, height: CONTROL.sm, paddingHorizontal: SPACE.sm }} hoverStyle={hover} focusVisibleStyle={focus}
            selectedStyle={{ backgroundColor: p.ashActive, borderColor: p.graphite }} disabledStyle={disabled}
            onPress={() => { if (mode() !== id) reset(id); }}><Text style={label}>{tr(name)}</Text></Button>)}
        </View>
        <If when={local()} else={<View style={{ gap: GAP.related }}>
          <Text style={hint}>{tr("只同步供应商与凭证。Token 需有 gist 权限，可创建和读写 Gist。PiDeck 不保存 Token。")}</Text>
          <View style={row}>
            <Input masked autoComplete="off" accessibilityLabel={tr("短期 GitHub Token")} placeholder={tr("GitHub Token")} value={token()} readonly={busy()}
              onChange={({ value }) => { token.set(value); invalidate(); }} style={field} />
            <Button accessibilityLabel={tr("申请 GitHub Token")} disabled={busy()} style={button} hoverStyle={hover}
              focusVisibleStyle={focus} disabledStyle={disabled} onPress={() => void createToken()}>
              <Text style={label}>{tr("申请 Token")}</Text>
            </Button>
          </View>
          <View style={row}>
            <Toggle p={p} label="使用独立密码" checked={separate()} disabled={busy()} onChange={value => {
              separate.set(value); password.set(""); repeat.set(""); invalidate();
            }} />
            <Text style={label}>{tr("使用独立密码")}</Text>
            <Text style={{ ...hint, ...fill }}>{tr(separate() ? "可更换 Token，其他设备需输入同一密码。" : "默认用 Token 加密。换设备需用同一枚 Token，请妥善保管。")}</Text>
          </View>
          <View>
            <Text style={hint}>{tr("自动查找 Secret Gist。它不会公开列出，但有链接的人能看到加密文件。")}</Text>
          </View>
        </View>}>
          <View style={{ gap: GAP.related }}>
            <View style={row}>
              <Button accessibilityLabel={tr(writing() ? "选择导出位置" : "选择快照文件")} disabled={busy()} style={button}
                disabledStyle={disabled} focusVisibleStyle={focus} hoverStyle={hover} onPress={() => void pick()}>
                <Text style={label}>{tr(writing() ? "选择导出位置" : "选择快照文件")}</Text>
              </Button>
              <Text tooltip={tip(p, path())} style={{ ...hint, ...fill, fontFamily: FONT_MONO, numberOfLines: 1, textOverflow: "ellipsis" }}>{path() || tr("尚未选择文件")}</Text>
            </View>
            <View style={{ ...row, gap: GAP.block }}>
              {scopes.map(([key, title]) => <View style={row}>
                <Toggle p={p} label={`包含${title}`} checked={scope()[key]} disabled={busy()} onChange={value => {
                  scope.set({ ...scope(), [key]: value }); invalidate();
                }} />
                <Text style={label}>{tr(title)}</Text>
              </View>)}
            </View>
          </View>
        </If>
        <If when={local() || separate()}>
          <View style={{ gap: GAP.related }}>
          <Text style={{ ...hint, color: plain() ? p.warning : p.graphite }}>{tr(mode() === "push" ? "上传会替换已有快照，请使用原密码。新密码至少 8 个字符。"
            : mode() === "pull" ? "输入上传时使用的密码。预览不会更改本地配置。"
            : mode() === "import" ? "只导入文件中包含的所选配置。明文偏好文件无需密码。"
            : plain() ? "偏好将以明文导出。填写密码可加密，不会覆盖已有文件。" : "导出到新文件，不覆盖已有文件。密码至少 8 个字符，仅导出偏好可留空。")}</Text>
          <View style={row}>
            <Input masked autoComplete="off" accessibilityLabel={tr("配置加密密码")} placeholder={tr(writing() ? "加密密码" : "快照密码")} value={password()} readonly={busy()}
              onChange={({ value }) => { password.set(value); invalidate(); }} style={field} />
            <If when={writing()}>
              <Input masked autoComplete="off" accessibilityLabel={tr("确认加密密码")} placeholder={tr("再次输入密码（推荐）")} value={repeat()} readonly={busy()}
                onChange={({ value }) => { repeat.set(value); invalidate(); }} style={field} />
            </If>
          </View>
          </View>
        </If>
        <If when={!!preview()}>
          {() => <View style={{ gap: GAP.related, backgroundColor: p.canvas, borderRadius: RADIUS.control, padding: SPACE.md }}>
            <Text style={{ ...label, fontWeight: 600 }}>{preview() ? counts(preview()!) : ""}</Text>
            <If when={mode() === "push"}>
              <Text style={{ ...hint, color: p.warning }}>{tr(preview()?.remoteExists ? "远端快照已存在，确认后将整体替换。" : "确认后将自动创建 Secret Gist 并上传加密快照。")}</Text>
            </If>
            <If when={!writing()}>
              <Text style={hint}>{tr("新增 %{added} 项 · 冲突 %{conflicts} 项", { added: preview()?.added.length ?? 0, conflicts: preview()?.conflicts.length ?? 0 })}</Text>
              {(preview()?.added ?? []).map(item => <Text style={label}>{tr("新增：%{item}", { item })}</Text>)}
              {(preview()?.conflicts ?? []).map(item => <Text style={label}>{tr("冲突：%{item}", { item })}</Text>)}
              <If when={!!preview()?.conflicts.length}>
                <View style={row}>
                  <Toggle p={p} label="覆盖同名冲突与偏好变更" checked={overwrite()} disabled={busy()} onChange={value => overwrite.set(value)} />
                  <Text style={{ ...label, ...fill, color: overwrite() ? p.warning : p.charcoal }}>{tr(overwrite() ? "替换全部冲突项，包括有变更的偏好" : "保留本地冲突项（开启后替换）")}</Text>
                </View>
              </If>
            </If>
          </View>}
        </If>
        <View style={row}>
          <Text accessibilityLiveRegion="polite" style={{ ...hint, ...fill, color: notice() ? p.success : p.danger }}>{notice() || failure() || validation()}</Text>
          <If when={!!preview()}>
            <Button accessibilityLabel={tr("取消预览")} style={button} hoverStyle={hover} focusVisibleStyle={focus} disabled={busy()} disabledStyle={disabled} onPress={invalidate}>
              <Text style={label}>{tr("取消预览")}</Text>
            </Button>
          </If>
          <Button accessibilityLabel={submit()} disabled={busy() || !valid()} disabledStyle={disabled} onPress={() => void run()}
            style={{ ...button, backgroundColor: p.brand }} hoverStyle={{ backgroundColor: p.brandHover }} focusVisibleStyle={focus}>
            <Text style={{ ...label, color: p.onBrand, fontWeight: 500 }}>{busy() ? tr("处理中…") : submit()}</Text>
          </Button>
        </View>
      </View>}
    </If>
  </Card>;
}
