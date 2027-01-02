import { keymap, mount, setColorScheme, signal, Text, View } from "nsh";
import { TitleBar } from "nsh/base";
import { Window } from "nsh/desktop";
import { coreApi, type ChatImage } from "../ui/api";
import { SharePreview } from "../ui/MessageShareBar";
import { Timeline } from "../ui/Timeline";
import { ImageLightbox, ImageLightboxView } from "../ui/ImageLightbox";
import { applyLanguage } from "../ui/i18n";
import { ChatImages } from "../ui/ImageStrip";
import { createWorkbench } from "../ui/workbench";
import { DARK, LIGHT } from "../ui/theme";

const src = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=";
const images = [
  { src, name: "用于验证图片工具栏与系统窗口按钮不重叠的长文件名.png" },
  { src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAMAAABEpIrGAAAACVBMVEUZGBftZjD//PR+5Ut9AAAAT0lEQVR4nOXQORIAIAgDwMj/H21jgSSSGUtNy3oE4KFEigXShBMVkCCgf7JRW6kBuAEjRb4hgL2hAarFOorjHhjAgNq8AlpNATTPgIc/ZAKQ4gGRh/75sQAAAABJRU5ErkJggg==", name: "第二张图片.png" },
];
applyLanguage("zh-CN");
const gallery = signal(false);
const reads = signal(0);
let release: () => void;
const slow = new Promise<void>(resolve => { release = resolve; });
keymap.bind("f6", () => release(), { when: "always" });
const wb = createWorkbench({
  ...coreApi,
  async readLocalImage({ path }) {
    await Promise.resolve();
    reads.update(n => n + 1);
    if (path === "1.png") await slow;
    if (path === "2.png") throw new Error("文件不可读");
    return { path, name: path, size: 68, mimeType: "image/png", dataUrl: images[Number(path.split(".")[0]) % 2].src };
  },
});
wb.timeline.set([{ id: "gallery", kind: "assistant", blocks: [{ type: "text",
  text: Array.from({ length: 12 }, (_, i) => `![图示 ${i + 1}](${i + 1}.png)`).join("\n\n"),
}] }]);
const attachments: ChatImage[] = images.map(({ src }) => ({ type: "image", mimeType: "image/png", data: src.split(",")[1] }));
const shown = signal(false);
const share = signal(false);
const dark = signal(false);
const index = signal(0);
const notice = signal("");
const opened = signal("");
const saveMode = signal("success");

mount(() => (
  <Window id="main" titleBar={{ style: "hidden", height: 42 }}>
    <View style={{ flex: 1, backgroundColor: dark() ? DARK.canvas : LIGHT.canvas }}>
      <TitleBar style={{ height: 42, minHeight: 42 }}><Text>图片工具栏测试</Text></TitleBar>
      <View accessibilityLabel="打开预览" onPress={() => { index.set(0); shown.set(true); }}><Text>打开预览</Text></View>
      <View accessibilityLabel="切换暗色" onPress={() => { dark.set(!dark()); setColorScheme(dark() ? "dark" : "light"); }}><Text>切换暗色</Text></View>
      <View accessibilityLabel="模拟保存失败" onPress={() => saveMode.set("failure")}><Text>模拟保存失败</Text></View>
      <View accessibilityLabel="模拟取消保存" onPress={() => saveMode.set("cancel")}><Text>模拟取消保存</Text></View>
      <View accessibilityLabel="英文无名预览" onPress={() => {
        applyLanguage("en");
        wb.openImageLightbox([{ src }, images[1]]);
      }}><Text>英文无名预览</Text></View>
      <ChatImages wb={wb} p={dark() ? DARK : LIGHT} images={attachments} />
      <View accessibilityLabel="预览分享图片" onPress={() => share.set(true)}><Text>预览分享图片</Text></View>
      <If when={share()}>
        {() => <SharePreview wb={wb} p={LIGHT} images={images.map((image, i) => ({ ...image, height: i ? 3200 : 240 }))}
          close={() => share.set(false)} />}
      </If>
      <View accessibilityLabel="多图回复" onPress={() => gallery.set(true)}><Text>多图回复</Text></View>
      <If when={gallery()}>
        {() => <View style={{ flex: 1 }}>
          <Text testID="reads">{String(reads())}</Text>
          <Timeline wb={wb} p={dark() ? DARK : LIGHT} />
        </View>}
      </If>
      <ImageLightbox wb={wb} p={dark() ? DARK : LIGHT} />
      <Text>{notice()}</Text>
      <Text>{opened()}</Text>
      <If when={shown()}>
        {() => <ImageLightboxView
          p={dark() ? DARK : LIGHT} images={() => images} index={index} onIndexChange={index.set}
          onClose={() => shown.set(false)}
          onOpenExternal={async item => { opened.set(`打开了 ${item.name}`); }}
          onSave={async item => {
            if (saveMode() === "failure") throw new Error("没有写入权限");
            if (saveMode() === "cancel") return null;
            return `C:\\Pictures\\${item.name}`;
          }}
          onNotice={notice.set}
        />}
      </If>
    </View>
  </Window>
));
