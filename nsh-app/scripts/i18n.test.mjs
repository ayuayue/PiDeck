import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeLanguage, resolveLanguage, translateMessage } from "../ui/i18n/format.ts";
import { coreMessages } from "../ui/i18n/core.ts";
import { settingsMessages } from "../ui/i18n/settings.ts";
import { auxiliaryMessages } from "../ui/i18n/auxiliary.ts";
import { helperMessages } from "../ui/i18n/helpers.ts";
import { timelineMessages } from "../ui/i18n/timeline.ts";
import { desktopMessages } from "../ui/i18n/desktop.ts";
import { resourceMessages } from "../ui/i18n/resources.ts";

const messages = { ...coreMessages, ...settingsMessages, ...auxiliaryMessages, ...helperMessages, ...timelineMessages, ...desktopMessages, ...resourceMessages };
test("language preferences and system language families", () => {
  assert.equal(normalizeLanguage(undefined), "system");
  assert.equal(normalizeLanguage("fr"), "system");
  assert.equal(normalizeLanguage("zh-CN"), "zh-CN");
  assert.equal(normalizeLanguage("en"), "en");
  assert.equal(resolveLanguage(["zh-Hans-CN", "en-US"]), "zh-CN");
  assert.equal(resolveLanguage(["en-GB", "zh-CN"]), "en");
  assert.equal(resolveLanguage(["fr-FR", "zh-TW"]), "zh-CN");
  assert.equal(resolveLanguage(["ja-JP"]), "en");
  assert.equal(resolveLanguage([]), "en");
});
test("fallbacks and safe named interpolation preserve user text", () => {
  const dict = { "完成 %{count}：%{name}": "Done %{count}: %{name}" };
  const params = { count: 2, name: "中文 %{count} $&" };
  assert.equal(translateMessage("完成 %{count}：%{name}", "en", dict, params), "Done 2: 中文 %{count} $&");
  assert.equal(translateMessage("完成 %{count}：%{name}", "zh-CN", dict, params), "完成 2：中文 %{count} $&");
  assert.equal(translateMessage("missing %{name}", "en", dict, params), "missing 中文 %{count} $&");
  assert.equal(translateMessage("完成 %{count}：%{name}", "en", dict), "Done %{count}: %{name}");
  assert.equal(translateMessage("constructor", "en", dict), "constructor");
});
test("literal application messages have English translations", () => {
  const missing = [];
  function scan(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === "i18n" || entry.name.endsWith("Preview.tsx")) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { scan(path); continue; }
      if (!/\.tsx?$/.test(entry.name)) continue;
      const source = readFileSync(path, "utf8");
      // Missing tr() calls were previously invisible, especially on newly merged screens.
      for (const match of source.matchAll(/>([^<>{}]*[一-龥][^<>{}]*)<\/Text>/g)) {
        missing.push({ path, rawText: match[1].trim() });
      }
      for (const match of source.matchAll(/}[ \t]*([一-龥]+)[ \t]*(?=<\/|$)/gm)) {
        missing.push({ path, rawSuffix: match[1] });
      }
      // Shared controls translate their own literal props. Check those keys and settings metadata too.
      for (const match of source.matchAll(/\b(?:accessibilityLabel|placeholder|tooltip|label|title|desc)="([^"\n]*[一-龥][^"\n]*)"/g)) {
        if (!Object.hasOwn(messages, match[1])) missing.push({ path, key: match[1] });
      }
      const pattern = /\btr\(\s*(["'])(.*?)\1/g;
      for (const match of source.matchAll(pattern)) {
        const escapes = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "0": "\0", '"': '"', "'": "'", "\\": "\\" };
        const key = match[2].replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[nrtbfv0"'\\])/g, (_, escape) =>
          escape.startsWith("u") || escape.startsWith("x") ? String.fromCharCode(parseInt(escape.slice(1), 16)) : escapes[escape]);
        if (/[一-龥]/.test(key) && !Object.hasOwn(messages, key)) missing.push({ path, key });
      }
    }
  }
  scan(fileURLToPath(new URL("../ui/", import.meta.url)));
  assert.equal(missing.length, 0, `Untranslated application messages (first eight): ${JSON.stringify(missing.slice(0, 8))}`);
});

test("built-in import and ACP preset metadata has English copy", () => {
  for (const file of ["imports.rs", "settings.rs"]) {
    const source = readFileSync(new URL("../ext/pideck-core/src/" + file, import.meta.url), "utf8");
    const presets = source.match(/(?:SourceInfo|AcpPreset) \{ id: "[^"\n]+"[^\n]+/g) ?? [];
    assert.ok(presets.length, file);
    for (const entry of presets) {
      for (const [, value] of entry.matchAll(/\b(?:name|description|note): "([^"]*[一-龥][^"]*)"/g)) {
        assert.ok(Object.hasOwn(messages, value), file + ": " + value);
      }
    }
  }
});

test("every translation keeps exactly the same named parameters", () => {
  const placeholders = (s) => [...s.matchAll(/%{([^}]+)}/g)].map((m) => m[1]).sort();
  for (const [source, translated] of Object.entries(messages)) {
    assert.ok(translated.trim(), source);
    assert.deepEqual(placeholders(translated), placeholders(source), source);
  }
});
