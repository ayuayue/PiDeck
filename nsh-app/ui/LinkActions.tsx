import { tr } from "./i18n";
import { Text, type JSX } from "nsh";
import { ContextMenu, MenuItem, type TextViewContextMenuSelectEvent, type TextViewLinkPressEvent, type TextViewMenuItem } from "nsh/base";
import { isExternalWebUrl, parseFileLinkTarget, type ParsedFileLink } from "./fileLinks";
import { SPACE, type Palette } from "./theme";
import type { Workbench } from "./workbench";

const local = ["file", "path", "pideck-file"];
const web = ["https", "http"];
const fileItems = [
  { id: "split", label: "在分屏编辑器中打开" },
  { id: "preview", label: "预览文件" },
  { id: "editor", label: "选择编辑器打开" },
  { id: "reveal", label: "打开文件位置" },
  { id: "path", label: "复制文件路径" },
  { id: "relative", label: "复制相对路径" },
  { id: "link", label: "复制链接" },
];
const webItems = [
  { id: "browser", label: "用默认浏览器打开" },
  { id: "link", label: "复制链接" },
];
export const linkMenu: TextViewMenuItem[] = [
  ...webItems.map(item => ({ ...item, get label() { return tr(item.label); }, linkSchemes: web })),
  ...fileItems.map(item => ({ ...item, get label() { return tr(item.label); }, linkSchemes: local })),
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

export function linkActions(wb: Workbench, source?: () => string) {
  const resolve = (url: string) => source ? documentUrl(url, source()) : url;
  const select = ({ id, url }: TextViewContextMenuSelectEvent) => {
    if (!url || id === "copy") return;
    const target = resolve(url);
    if (isExternalWebUrl(target)) {
      if (id === "link") void wb.copyText(target, tr("已复制链接"));
      if (id === "browser") void wb.openFileLink(target);
      return;
    }
    const file = parseFileLinkTarget(target, wb.selectedProject()?.path);
    if (file) fileAction(wb, file, id);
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
  return { select, press };
}

export function ResourceMenu(props: { wb: Workbench; p: Palette; url: string; trigger: JSX.Element }) {
  const { wb, p, url, trigger } = props;
  const file = parseFileLinkTarget(url, wb.selectedProject()?.path);
  const items = file ? fileItems.filter(item => file.relativePath || item.id !== "relative")
    : isExternalWebUrl(url) ? webItems : [];
  if (!items.length) return trigger;
  const actions = linkActions(wb);
  return (
    <ContextMenu trigger={trigger} popupStyle={{ width: 186, padding: SPACE.xs, backgroundColor: p.paper,
      borderWidth: 1, borderColor: p.hairlineStrong, borderRadius: 10, boxShadow: p.shadowModal }}>
      <Each of={items} key={item => item.id}>
        {item => (
          <MenuItem onSelect={() => actions.select({ id: item().id, url })}
            style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 6 }} hoverStyle={{ backgroundColor: p.ash }}>
            <Text style={{ fontSize: 12.5, lineHeight: 17, color: p.charcoal }}>{tr(item().label)}</Text>
          </MenuItem>
        )}
      </Each>
    </ContextMenu>
  );
}
