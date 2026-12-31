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

const messages = { ...coreMessages, ...settingsMessages, ...auxiliaryMessages, ...helperMessages, ...timelineMessages };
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

test("every translation keeps exactly the same named parameters", () => {
  const placeholders = (s) => [...s.matchAll(/%{([^}]+)}/g)].map((m) => m[1]).sort();
  for (const [source, translated] of Object.entries(messages)) {
    assert.ok(translated.trim(), source);
    assert.deepEqual(placeholders(translated), placeholders(source), source);
  }
});
