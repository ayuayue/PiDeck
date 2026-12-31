import { colorScheme, keymap, mount, signal, Text, View } from "nsh";
import { ModelDropdown, modelFavoriteKey } from "../ui/ComposerPickers";
import { BRIGHT_WHITE, DARK } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";
import { applyLanguage } from "../ui/i18n";

applyLanguage("zh-CN");

const acp = signal(false);
const wb = { ...createWorkbench(), usesAcp: acp };
function loadCatalog(useAcp: boolean) {
  acp.set(useAcp);
  const catalog = Array.from({ length: 480 }, (_, i) => ({
    provider: useAcp ? "Claude Agent" : `Provider ${Math.floor(i / 160)}`,
    id: `model-${i}`,
    name: `Model ${i}`,
    reasoning: true,
    description: useAcp && i % 3 !== 0 ? "Model description" : undefined,
  }));
  wb.chat.models.set(catalog);
  wb.chat.model.set(catalog[251]);
  wb.favoriteModels.set([modelFavoriteKey(catalog[0].provider, catalog[0].id)]);
}

// 模拟弹窗已打开后，ACP 返回会话实际选中的模型。
keymap.bind("f6", () => {
  if (acp()) wb.chat.model.set(wb.chat.models()[412]);
}, { when: "always", overFocused: true });

const models = [
  ...Array.from({ length: 18 }, (_, i) => ({
    provider: "Provider A",
    id: `a-model-${i}`,
    name: `Alpha ${i}`,
    reasoning: true,
  })),
  ...Array.from({ length: 18 }, (_, i) => ({
    provider: "Provider B",
    id: `b-model-${i}`,
    name: `Beta ${i}`,
    reasoning: true,
  })),
];
wb.chat.models.set(models);
wb.chat.model.set(models[models.length - 1]);
wb.favoriteModels.set([modelFavoriteKey(models[0].provider, models[0].id)]);
const displayName = () => wb.chat.model()?.name ?? "";

function Preview() {
  const palette = () => colorScheme() === "dark" ? DARK : BRIGHT_WHITE;
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "flex-end", padding: 24, backgroundColor: palette().canvas }}>
      <Each of={["pi", "ACP"]}>
        {(backend) => (
          <View role="button" accessible accessibilityLabel={`长列表 ${backend()}`} onPress={() => loadCatalog(backend() === "ACP")}>
            <Text style={{ color: palette().graphite }}>{backend()}</Text>
          </View>
        )}
      </Each>
      <Text testID="focus-model-name" style={{ fontSize: 11, color: palette().graphite }}>
        {displayName()}
      </Text>
      <Each of={[colorScheme()]} key={(scheme) => scheme}>
        {() => <ModelDropdown wb={wb} p={palette()} displayName={displayName} />}
      </Each>
    </View>
  );
}

mount(Preview);
