import { tr } from "./i18n";
import { Image, linkedSignal, View } from "nsh";
import { X } from "nsh-icon-lucide";
import type { ChatImage } from "./api";
import { ImageLightboxView } from "./ImageLightbox";
import { GAP, EASE_OUT, type Palette } from "./theme";
import type { LightboxImageItem, Workbench } from "./workbench";
import { IconButton, tip } from "./widgets";

function toLightboxItems(images: ChatImage[]): LightboxImageItem[] {
  return images.map((item, i) => ({
    src: `data:${item.mimeType};base64,${item.data}`,
    name: tr("图片 %{count}", { count: i + 1 }),
  }));
}

export function ChatImages(props: {
  images: ChatImage[];
  p: Palette;
  wb?: Workbench;
  remove?: (index: number) => void;
  toolPreview?: boolean;
  imagesReady?: () => boolean;
  onError?: () => void;
}) {
  const p = props.p;
  const size = () => props.toolPreview ? { width: 168, height: 112 } : { width: 68, height: 56 };
  const localIndex = linkedSignal<number | null>(() => {
    void props.images;
    return null;
  });
  const closeLocal = () => localIndex.set(null);

  const openPreview = (index: number) => {
    const items = toLightboxItems(props.images);
    if (!items.length) return;
    if (props.wb && props.wb.hasLightboxHost()) {
      props.wb.openImageLightbox(items, index);
      return;
    }
    localIndex.set(index);
  };

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
      <Each of={props.images} key={(_, i) => i}>
        {(item, index) => {
          const src = () => `data:${item().mimeType};base64,${item().data}`;
          return (
            <View style={{ position: "relative" }}>
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel={tr("查看图片 %{count}", { count: index() + 1 })}
                tooltip={tip(p, tr("点击预览大图"))}
                onPress={() => openPreview(index())}
                style={{
                  borderRadius: 8,
                  overflow: "hidden",
                  backgroundColor: p.ash,
                  borderWidth: 1,
                  borderColor: p.hairline,
                  ...EASE_OUT,
                }}
                hoverStyle={{ borderColor: p.brandBorder }}
              >
                <If when={props.imagesReady?.() ?? true} else={<View style={size()} />}>
                  {() => (
                    <Image
                      src={src()}
                      onError={props.onError}
                      style={{ ...size(), objectFit: props.toolPreview ? "contain" : "cover" }}
                    />
                  )}
                </If>
              </View>
              <If when={!!props.remove}>
                <View style={{ position: "absolute", top: 2, right: 2, borderRadius: 10, backgroundColor: p.paper }}>
                  <IconButton
                    p={p}
                    icon={X}
                    size={20}
                    iconSize={12}
                    tooltip={tr("移除图片")}
                    accessibilityLabel={tr("移除图片 %{count}", { count: index() + 1 })}
                    onPress={() => props.remove?.(index())}
                  />
                </View>
              </If>
            </View>
          );
        }}
      </Each>
      <If when={localIndex() !== null}>
        {() => (
          <ImageLightboxView
            p={p}
            images={() => toLightboxItems(props.images)}
            index={() => localIndex() ?? 0}
            onIndexChange={(next) => localIndex.set(next)}
            onClose={closeLocal}
            onOpenExternal={props.wb ? (item) => props.wb!.openImageExternal(item) : undefined}
            onNotice={props.wb ? (text, tone) => props.wb!.showToast(text, tone) : undefined}
          />
        )}
      </If>
    </View>
  );
}
