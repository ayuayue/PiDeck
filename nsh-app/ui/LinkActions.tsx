import { tr } from "./i18n";
import { platform, signal, Text, View, type JSX } from "nsh";
import {
  ContextMenu, MenuItem, MenuSeparator, type TextViewContextMenuSelectEvent, type TextViewCustomNode,
  type TextViewLinkPressEvent, type TextViewMenuItem, type TextViewSelectionEvent,
} from "nsh/base";
import { Columns2, Copy, ExternalLink, Eye, FileSymlink, FolderOpen, Link2, SquarePen, TextSelect } from "nsh-icon-lucide";
import { isExternalWebUrl, parseFileLinkTarget, type ParsedFileLink } from "./fileLinks";
import { Icon } from "./icon";
import { CONTROL, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { Kbd, tip } from "./widgets";
import type { Workbench } from "./workbench";

const local = ["file", "path", "pideck-file"];
const web = ["https", "http"];
const copyLink = { id: "link", label: "复制链接", icon: Link2 };
const fileItems = [
  { id: "split", label: "在分屏编辑器中打开", icon: Columns2 },
  { id: "preview", label: "预览文件", icon: Eye },
  { id: "editor", label: "选择编辑器打开", icon: SquarePen },
  { id: "reveal", label: "打开文件位置", icon: FolderOpen },
  { id: "path", label: "复制文件路径", icon: Copy },
  { id: "relative", label: "复制相对路径", icon: FileSymlink },
  copyLink,
];
const webItems = [
  { id: "browser", label: "用默认浏览器打开", icon: ExternalLink },
  copyLink,
];
export const linkMenu: TextViewMenuItem[] = [
  ...webItems.map(item => ({ id: item.id, get label() { return tr(item.label); }, linkSchemes: web })),
  ...fileItems.map(item => ({ id: item.id, get label() { return tr(item.label); }, linkSchemes: local })),
  { id: "openLink", get label() { return tr("打开链接"); }, linkSchemes: ["mailto", "tel"] },
  { id: "copyLink", get label() { return tr("复制链接"); }, linkSchemes: ["mailto", "tel"] },
  { id: "copy", get label() { return tr("复制选中文本"); } },
];

export function fileUrl(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const encoded = normalized.split("/").map((part, i) =>
    i === 0 && /^[a-z]:$/i.test(part) ? part : encodeURIComponent(part),
  ).join("/");
  if (encoded.startsWith("//")) return `file:${encoded}`;
  return `file://${encoded.startsWith("/") ? "" : "/"}${encoded}`;
}

export function documentUrl(url: string, source: string): string {
  if (!url || /^(?:[a-z][\w+.-]*:|[\\/#])/i.test(url)) return url;
  const dir = source.slice(0, source.lastIndexOf("/") + 1);
  return dir.split("/").map(encodeURIComponent).join("/") + url;
}

function fileAction(wb: Workbench, file: ParsedFileLink, id: string) {
  const { absolutePath: path, path: rawPath, relativePath, line, column, displayName: label } = file;
  switch (id) {
    case "split":
      if (file.isImage) void wb.openFileLink(rawPath || fileUrl(path));
      else void wb.openInEditorPane({ path, rawPath, relativePath, line, column, label });
      break;
    case "preview":
      if (relativePath) wb.openFileInDrawer(relativePath);
      else if (file.isImage) void wb.openFileLink(rawPath || fileUrl(path));
      else void wb.openInEditorPane({ path, rawPath, relativePath, line, column, label });
      break;
    case "editor":
    case "reveal":
      void wb.openTargetInEditor({ path, rawPath, relativePath, line, column, label, kind: "file" },
        id === "editor" ? { forceAsk: true } : { editorId: "file-manager" });
      break;
    case "path": void wb.copyText(path, tr("已复制文件路径")); break;
    case "relative":
      if (relativePath) void wb.copyText(relativePath, tr("已复制相对路径"));
      else wb.showToast(tr("文件不在当前项目内"), "info");
      break;
    case "link": {
      const hash = line ? `#L${line}${column ? `C${column}` : ""}` : "";
      void wb.copyText(fileUrl(path) + hash, tr("已复制链接"));
    }
  }
}

function resourceAction(wb: Workbench, url: string, id: string) {
  if (isExternalWebUrl(url)) {
    if (id === "link") void wb.copyText(url, tr("已复制链接"));
    if (id === "browser") void wb.openFileLink(url);
    return;
  }
  const file = parseFileLinkTarget(url, wb.selectedProject()?.path);
  if (file) fileAction(wb, file, id);
}

export function linkActions(wb: Workbench, p: Palette, source?: () => string) {
  const resolve = (url: string) => source ? documentUrl(url, source()) : url;
  const select = ({ id, url }: TextViewContextMenuSelectEvent) => {
    if (url && id !== "copy") resourceAction(wb, resolve(url), id);
  };
  const press = ({ url, modifiers }: TextViewLinkPressEvent) => {
    if (modifiers.alt && isExternalWebUrl(url)) return select({ id: "browser", url });
    const target = resolve(url);
    const file = source && parseFileLinkTarget(target, wb.selectedProject()?.path);
    if (file && !file.isImage) {
      if (wb.editors.openMode() === "builtin") {
        void wb.openInEditorPane({
          path: file.absolutePath,
          rawPath: file.path,
          relativePath: file.relativePath,
          line: file.line,
          column: file.column,
          label: file.displayName,
        });
        return;
      }
      if (file.relativePath) {
        wb.openFileInDrawer(file.relativePath);
        return;
      }
    }
    void wb.openFileLink(target);
  };
  const selected = signal("");
  const selection = ({ text }: TextViewSelectionEvent) => selected.set(text);
  const render = (node: TextViewCustomNode) => {
    const url = node.attributes?.url;
    const label = node.content?.[0];
    if (node.name !== "pideck-link" || !url || (label?.type !== "text" && label?.type !== "code")) return <View />;
    const text = label.type === "code" ? label.code : label.text;
    const trigger = (
      <Text role="link" focusable class="cursor-pointer" tooltip={tip(p, node.attributes?.title || url)}
        focusVisibleStyle={{ backgroundColor: p.ashHover }}
        onPress={({ modifiers }) => press({ url, modifiers })}
        style={{ color: p.info, textDecorationLine: "underline",
          ...(label.type === "code" ? { fontFamily: FONT_MONO, fontSize: TYPE.control, backgroundColor: p.ash } : {}) }}>
        {text}
      </Text>
    );
    return (
      <View class="align-text-bottom" copyText={text}>
        <ResourceMenu wb={wb} p={p} url={resolve(url)} trigger={trigger} selection={selected} />
      </View>
    );
  };
  return { select, press, render, selection };
}

export function ResourceMenu(props: {
  wb: Workbench; p: Palette; url: string; trigger: JSX.Element; selection?: () => string;
}) {
  const { wb, p, url, trigger } = props;
  const file = parseFileLinkTarget(url, wb.selectedProject()?.path);
  const items = file ? fileItems.filter(item => file.relativePath || item.id !== "relative")
    : isExternalWebUrl(url) ? webItems : [];
  if (!items.length) return trigger;
  const divider = () => <MenuSeparator style={{ height: 1, marginVertical: SPACE.xs, backgroundColor: p.hairline }} />;
  const row = (item: { id: string; label: string; icon: string }, onSelect: () => void) => (
    <MenuItem onSelect={onSelect} accessibilityLabel={tr(item.label)}
      style={{ minHeight: CONTROL.md, justifyContent: "center", paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control }}
      hoverStyle={{ backgroundColor: p.ashHover }} focusStyle={{ backgroundColor: p.ashHover }}
      activeStyle={{ backgroundColor: p.ashActive }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
        <Icon icon={item.icon} size={TYPE.body} style={{ color: p.slate }} />
        <Text style={{ flex: 1, fontFamily: FONT_SANS, fontSize: TYPE.control, color: p.charcoal }}>{tr(item.label)}</Text>
        {item.id === "copy" ? <Kbd p={p}>{platform.os === "macos" ? "⌘C" : "Ctrl+C"}</Kbd> : null}
      </View>
    </MenuItem>
  );
  return (
    <ContextMenu trigger={trigger} popupStyle={{ width: 204, padding: SPACE.xs, backgroundColor: p.paper,
      borderWidth: 1, borderColor: p.hairlineStrong, borderRadius: RADIUS.panel, boxShadow: p.shadowPopover }}>
      <Each of={items} key={item => item.id}>
        {item => (
          <View>
            {item().id === "path" ? divider() : null}
            {row(item(), () => resourceAction(wb, url, item().id))}
          </View>
        )}
      </Each>
      <If when={!!props.selection?.()}>
        {() => {
          const text = props.selection?.() ?? "";
          return <View>
            {divider()}
            {row({ id: "copy", label: "复制选中文本", icon: TextSelect }, () => void wb.copyText(text, tr("已复制选中文本")))}
          </View>;
        }}
      </If>
    </ContextMenu>
  );
}
