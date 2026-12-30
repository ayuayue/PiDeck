import { mount, Text, View } from "nsh";
import { ModelDropdown, modelFavoriteKey } from "../ui/ComposerPickers";
import { BRIGHT_WHITE } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

const wb = createWorkbench();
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
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "flex-end", padding: 24, backgroundColor: BRIGHT_WHITE.canvas }}>
      <Text testID="focus-model-name" style={{ fontSize: 11, color: BRIGHT_WHITE.graphite }}>
        {displayName()}
      </Text>
      <ModelDropdown wb={wb} p={BRIGHT_WHITE} displayName={displayName} />
    </View>
  );
}

mount(Preview);
