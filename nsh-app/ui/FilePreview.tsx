import { tr } from "./i18n";
import { computed, effect, Image, Scroll, signal, Text, View } from "nsh";
import { Editor, Tab, Tabs, TextView } from "nsh/base";
import type { FileContent, LocalImageData } from "./api";
import { isImageFilePath, isLocalImageSrc } from "./fileLinks";
import { parseManagedDocument } from "./markdownTable";
import { documentUrl, fileUrl, linkActions, linkMenu, ResourceMenu } from "./LinkActions";
import { MarkdownImageNode, textViewStyles } from "./Timeline";
import { CONTROL, FONT_MONO, SPACE, TYPE, type Palette } from "./theme";
import type { Workbench } from "./workbench";
import { Spinner, tip } from "./widgets";

type PreviewProps = { wb: Workbench; p: Palette; file: () => FileContent };

function DocumentPreview(props: PreviewProps) {
  const { wb, p, file } = props;
  const source = () => file().path;
  const html = () => /\.html?$/i.test(file().name);
  const links = linkActions(wb, p, source);
  const doc = computed(() => parseManagedDocument(file().content, { html: html() }));
  const styles = textViewStyles(p);
  return (
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View style={{ paddingHorizontal: SPACE.lg, paddingBottom: SPACE.xl, paddingTop: SPACE.md, minWidth: 0 }}>
        <TextView
          selectable
          html={!doc() && html() ? file().content : undefined}
          markdown={!doc() && !html() ? file().content : undefined}
          document={doc()}
          renderCustom={links.render}
          onSelectionChange={links.selection}
          styles={{ ...styles, root: { ...styles.root, fontSize: TYPE.body, lineHeight: 22 } }}
          contextMenu={linkMenu}
          onLinkPress={links.press}
          onContextMenuSelect={links.select}
          renderImage={(image, context) => (
            <MarkdownImageNode wb={wb} p={p} context={context} projectOnly
              image={{ ...image, src: documentUrl(image.src, source()) }}
              onOpen={img => isLocalImageSrc(img.src) ? void wb.openFileLink(img.src)
                : wb.openImageLightbox([{ src: img.src, name: img.alt }])} />
          )}
        />
      </View>
    </Scroll>
  );
}

function RawPreview(props: PreviewProps) {
  const { file, p } = props;
  return (
    <Editor
      value={file().content}
      language={file().binary ? "text" : file().name}
      readOnly
      lineNumbers={!file().binary}
      softWrap={!file().binary}
      folding={false}
      activeLine={false}
      fontSize={file().binary ? 11 : 12.5}
      lineHeight={20}
      fontFamily={FONT_MONO}
      style={{ flex: 1, minHeight: 0, backgroundColor: p.paper }}
    />
  );
}

function PicturePreview(props: PreviewProps) {
  const { wb, p, file } = props;
  const image = signal<LocalImageData | null>(null);
  const failed = signal(false);
  effect(() => {
    const current = file();
    const projectId = wb.selectedProjectId();

    if (!projectId || !wb.api.readLocalImage) {
      failed.set(true);
      return;
    }
    void wb.api.readLocalImage({ projectId, path: current.path }).then(data => {
      if (wb.files.preview() === current) image.set(data);
    }).catch(() => {
      if (wb.files.preview() === current) failed.set(true);
    });
  });
  const open = () => {
    const data = image();
    if (data) wb.openImageLightbox([{ src: data.dataUrl, path: data.path, name: data.name }]);
  };
  return (
    <If when={!failed()} else={
      <View style={{ flex: 1, minHeight: 0 }}>
        <Text style={{ color: p.graphite, padding: SPACE.md, fontSize: 12 }}>{tr("图片无法解码或超过 20 MB，显示原始内容。")}</Text>
        <RawPreview {...props} />
      </View>
    }>
      <If when={!!image()} else={<Spinner p={p} />}>
        {() => (
          <ResourceMenu wb={wb} p={p} url={fileUrl(image()?.path ?? "")} trigger={
            <View role="button" focusable accessible accessibilityLabel={tr("预览图片 %{name}", { name: file().name })}
              tooltip={tip(p, tr("点击查看大图"))} onPress={open}
              focusVisibleStyle={{ borderColor: p.ink }}
              style={{ padding: SPACE.lg, width: "100%", flex: 1, minHeight: 0, borderWidth: 1, borderColor: "transparent" }}>
              <Image src={image()?.dataUrl} onError={() => failed.set(true)}
                style={{ width: "100%", height: "100%", objectFit: "contain" }} />
            </View>
          } />
        )}
      </If>
    </If>
  );
}

export function FilePreview(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const file = () => wb.files.preview()!;
  const document = () => !file().binary && /\.(?:md|markdown|mdx|html?)$/i.test(file().name);
  const raw = signal(false);
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <If when={document()}>
        <Tabs orientation="horizontal" accessibilityLabel={tr("文档显示方式")}
          style={{ height: CONTROL.lg, flexShrink: 0, flexDirection: "row", paddingHorizontal: SPACE.xs, borderBottomWidth: 1, borderBottomColor: p.hairline }}
          indicatorStyle={{ height: 1.5, backgroundColor: p.inkStrong, bottom: 0 }}>
          <Each of={["预览", "源码"]}>
            {label => (
              <Tab selected={raw() === (label() === "源码")} onPress={() => raw.set(label() === "源码")}
                style={{ paddingHorizontal: SPACE.md, justifyContent: "center" }}>
                <Text style={{ fontSize: TYPE.caption, lineHeight: 16, fontWeight: raw() === (label() === "源码") ? 600 : 500, color: raw() === (label() === "源码") ? p.inkStrong : p.graphite }}>{tr(label())}</Text>
              </Tab>
            )}
          </Each>
        </Tabs>
      </If>
      <If when={isImageFilePath(file().name)} else={
        <If when={document() && !raw()} else={<RawPreview {...props} file={file} />}>
          {() => <DocumentPreview {...props} file={file} />}
        </If>
      }>
        {() => <PicturePreview {...props} file={file} />}
      </If>
    </View>
  );
}
