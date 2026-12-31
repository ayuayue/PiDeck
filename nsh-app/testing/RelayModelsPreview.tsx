import { mount, signal, Text, View } from "nsh";
import { ModelDropdown, modelFavoriteKey } from "../ui/ComposerPickers";
import { BRIGHT_WHITE, DARK } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

import { applyLanguage } from "../ui/i18n";

applyLanguage("zh-CN");
const wb = createWorkbench();
const models = [
  { provider: "api.example", id: "gpt-6.3-astra", name: "gpt-6.3-astra", reasoning: true },
  { provider: "magpie", id: "remote/relay/auto/gemini-4-neon", name: "Gemini 4 Neon · remote › relay", reasoning: true },
  { provider: "magpie", id: "sub2api/grok-4.7", name: "Grok 4.7", reasoning: true },
  { provider: "api.example", id: "gpt-6.1-sol", name: "GPT-6.1 Sol", reasoning: true },
  { provider: "magpie", id: "remote/relay/auto/deepseek-v4", name: "中转ds · remote › relay", reasoning: true },
  { provider: "magpie", id: "route-2", name: "Claude Sonnet", reasoning: true },
];
wb.chat.models.set(models);
wb.chat.model.set(models[4]);
wb.favoriteModels.set(models.slice(0, 3).map(m => modelFavoriteKey(m.provider, m.id)));
const dark = signal(false);
const displayName = () => wb.chat.model()?.name ?? "";

function Preview() {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "flex-end", padding: 24, backgroundColor: dark() ? DARK.canvas : BRIGHT_WHITE.canvas }}>
      <View role="button" accessible accessibilityLabel="切换主题" onPress={() => dark.set(!dark())}>
        <Text style={{ color: dark() ? DARK.ink : BRIGHT_WHITE.ink }}>切换主题</Text>
      </View>
      <If when={dark()} else={<ModelDropdown wb={wb} p={BRIGHT_WHITE} displayName={displayName} />}>
        {() => <ModelDropdown wb={wb} p={DARK} displayName={displayName} />}
      </If>
    </View>
  );
}

mount(Preview);
