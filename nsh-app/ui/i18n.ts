import { locale, localeSettings, signal } from "nsh";
import { setLocale } from "nsh/i18n";
import { profileMessages } from "./i18n/profiles";
import { coreMessages } from "./i18n/core";
import { settingsMessages } from "./i18n/settings";
import { auxiliaryMessages } from "./i18n/auxiliary";
import { helperMessages } from "./i18n/helpers";
import { timelineMessages } from "./i18n/timeline";
import { desktopMessages } from "./i18n/desktop";
import { resourceMessages } from "./i18n/resources";
import { normalizeLanguage, resolveLanguage, translateMessage, type Language, type MessageParams } from "./i18n/format";

export { normalizeLanguage, resolveLanguage } from "./i18n/format";
export type { Language } from "./i18n/format";

const messages: Record<string, string> = { ...coreMessages, ...settingsMessages, ...auxiliaryMessages, ...helperMessages, ...timelineMessages, ...desktopMessages, ...resourceMessages, ...profileMessages };
const preference = signal<Language>("system");

export function applyLanguage(value?: unknown): void {
  const language = normalizeLanguage(value);
  setLocale(language === "system" ? null : language);
  preference.set(language);
}

export function displayLanguage(): "zh-CN" | "en" {
  const selected = preference();
  if (selected !== "system") return selected;
  // NSH retains OS language priorities even when setLocale overrides its locale.
  return resolveLanguage([...localeSettings().languages, locale()]);
}

/** Only pass application-owned copy. Never pass messages, filenames or model output here. */
export function tr(source: string, params?: MessageParams): string {
  return translateMessage(source, displayLanguage(), messages, params);
}

export const LANGUAGE_OPTIONS: { id: Language; label: string }[] = [
  { id: "system", label: "跟随系统" },
  { id: "zh-CN", label: "简体中文" },
  { id: "en", label: "English" },
];
