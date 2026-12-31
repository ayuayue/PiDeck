export type Language = "system" | "zh-CN" | "en";
export type DisplayLanguage = Exclude<Language, "system">;
export type MessageParams = Record<string, string | number>;

export function normalizeLanguage(value?: unknown): Language {
  return value === "en" || value === "zh-CN" ? value : "system";
}

/** Match language families, not region strings; unsupported systems use English. */
export function resolveLanguage(languages: readonly string[]): DisplayLanguage {
  for (const tag of languages) {
    if (/^zh(?:-|$)/i.test(tag)) return "zh-CN";
    if (/^en(?:-|$)/i.test(tag)) return "en";
  }
  return "en";
}

/** Substitute declared parameters once; replacement values are never interpreted as templates. */
export function translateMessage(source: string, language: DisplayLanguage, messages: Readonly<Record<string, string>>, params: MessageParams = {}): string {
  const template = language === "en" && Object.hasOwn(messages, source) ? messages[source] : source;
  return template.replace(/%{([^}]+)}/g, (match, name: string) => Object.hasOwn(params, name) ? String(params[name]) : match);
}
