import { Image, linkedSignal, Overlay, Text, View } from "nsh";
import { X } from "nsh-icon-lucide";
import type { ChatImage } from "./api";
import type { Palette } from "./theme";
import { IconButton } from "./widgets";

export function ChatImages(props: { images: ChatImage[]; p: Palette; remove?: (index: number) => void }) {
  const p = props.p;
  const preview = linkedSignal(() => {
    void props.images;
    return "";
  });
  const close = () => preview.set("");
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Each of={props.images} key={(_, i) => i}>
        {(item, index) => {
          const src = () => `data:${item().mimeType};base64,${item().data}`;
          return (
            <View style={{ position: "relative" }}>
              <View role="button" accessible accessibilityLabel={"查看图片 " + (index() + 1)}
                onPress={() => preview.set(src())} style={{ borderRadius: 8, overflow: "hidden", backgroundColor: p.ash }}>
                <Image src={src()} style={{ width: 68, height: 56, objectFit: "cover" }} />
              </View>
              <If when={!!props.remove}>
                <View style={{ position: "absolute", top: 2, right: 2, borderRadius: 10, backgroundColor: p.paper }}>
                  <IconButton p={p} icon={X} size={20} iconSize={12} tooltip="移除图片"
                    accessibilityLabel={"移除图片 " + (index() + 1)} onPress={() => props.remove?.(index())} />
                </View>
              </If>
            </View>
          );
        }}
      </Each>
      <If when={!!preview()}>
        {() => (
          <Overlay onCancel={close} onPressOutside={close} style={{ top: 0, bottom: 0, left: 0, right: 0 }}>
            <View onPress={close} style={{ flex: 1, padding: 24, backgroundColor: "rgba(0,0,0,0.8)" }}>
              <View role="button" accessible accessibilityLabel="关闭图片预览" onPress={close} style={{ alignSelf: "flex-end", padding: 10 }}>
                <Text style={{ color: p.paper, backgroundColor: p.ink, padding: 6, borderRadius: 6 }}>关闭 · Esc</Text>
              </View>
              <Image src={preview()} style={{ flex: 1, width: "100%", objectFit: "contain" }} />
            </View>
          </Overlay>
        )}
      </If>
    </View>
  );
}
