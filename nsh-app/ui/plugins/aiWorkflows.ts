import { cleanup, effect, signal } from "nsh";
import type { ModelInfo } from "../api";
import type { AppSettings, PideckApi } from "../api";
import { tr } from "../i18n";

export const INPUT_ENHANCE = "pideck.input-enhance";
export const GIT_COMMIT_MESSAGE = "pideck.git-commit-message";
export const INPUT_PREDICTION = "pideck.input-prediction";
export const AI_PLUGIN_IDS = [INPUT_ENHANCE, GIT_COMMIT_MESSAGE, INPUT_PREDICTION] as const;
export type AiPluginId = typeof AI_PLUGIN_IDS[number];
export interface AiPluginPreference {
  enabled: boolean;
  model: { provider: string; id: string } | null;
  prompt: string;
}
export type AiPluginPrefs = Partial<Record<AiPluginId, AiPluginPreference>>;
export const AI_PLUGIN_INFO = {
  [INPUT_ENHANCE]: { name: "输入增强", description: "点击增强时，仅将当前草稿文字交给所选模型，不发送聊天消息。" },
  [GIT_COMMIT_MESSAGE]: { name: "Git 提交信息生成", description: "点击生成时，仅将已暂存的差异交给所选模型，不执行提交。" },
  [INPUT_PREDICTION]: { name: "输入预测", description: "回答结束后预测下一步输入，以占位提示呈现；不会自动发送。" },
} as const;
const disabled: AiPluginPreference = { enabled: false, model: null, prompt: "" };

export function createAiPluginHost(api: Pick<PideckApi, "settingsUpdate">, report: (message: string) => void) {
  const prefs = signal<AiPluginPrefs>({});
  const defaults = signal<AppSettings["aiPluginDefaults"]>(undefined);
  const pending = signal<Partial<Record<AiPluginId, boolean>>>({});
  let loaded = false;
  const pref = (id: AiPluginId) => prefs()[id] ?? disabled;
  const busy = (id: AiPluginId) => !!pending()[id];
  async function save(id: AiPluginId, next: AiPluginPreference) {
    if (!loaded || busy(id)) return false;
    pending.set({ ...pending(), [id]: true });
    try {
      if (!(await api.settingsUpdate({ aiPluginPrefs: { [id]: next } })).ok) throw Error();
      prefs.set({ ...prefs(), [id]: next });
      return true;
    } catch {
      report(tr("AI 插件设置保存失败"));
      return false;
    } finally {
      pending.set({ ...pending(), [id]: false });
    }
  }
  return {
    load(settings: Pick<AppSettings, "aiPluginPrefs" | "aiPluginDefaults">) {
      defaults.set(settings.aiPluginDefaults);
      if (loaded) return;
      loaded = true;
      prefs.set(settings.aiPluginPrefs ?? {});
    },
    pref, busy, save,
    defaultPrompt: (id: AiPluginId) => defaults()?.[id] ?? "",
  models: (items: ModelInfo[]) => items.filter(item => !item.groupDisabled),
  };
}

/** Scope and draft are tracked separately from the model call; an old reply never wins a local edit. */
export function useDraftGeneration(options: {
  scope: () => string;
  current: () => string;
  preference: () => AiPluginPreference;
  apply: (text: string) => void;
  fail: (error: unknown) => void;
}) {
  const busy = signal(false);
  let revision = 0;
  let disposed = false;
  effect(() => {
    options.scope();
    options.current();
    options.preference();
    revision++;
  });
  cleanup(() => { disposed = true; });
  async function run(generate: (draft: string) => Promise<{ text: string }>) {
    const scope = options.scope();
    const preference = options.preference();
    if (!scope || !preference.enabled || busy()) return;
    const draft = options.current();
    const stamp = revision;
    const current = () => !disposed && stamp === revision && scope === options.scope()
      && draft === options.current() && preference === options.preference();
    busy.set(true);
    try {
      const { text } = await generate(draft);
      if (current()) options.apply(text);
    } catch (error) {
      if (current()) options.fail(error);
    } finally {
      if (!disposed) busy.set(false);
    }
  }
  return { busy, run };
}
