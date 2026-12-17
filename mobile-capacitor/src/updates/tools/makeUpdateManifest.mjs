#!/usr/bin/env node
/**
 * Generate (or verify) the mobile release manifest the app's updater reads.
 *
 * The APK size and SHA-256 are computed from the file itself, so the manifest cannot drift
 * from the artifact that will be published. Nothing here is a placeholder: publish the very
 * same APK at --apk-url and upload the JSON beside it.
 *
 *   node mobile-capacitor/src/updates/tools/makeUpdateManifest.mjs \
 *     --apk android/app/build/outputs/apk/release/app-release.apk \
 *     --version-name 1.0.4 --version-code 5 \
 *     --apk-url https://github.com/ayuayue/PiDeck/releases/download/v1.0.4/PiDeck-mobile-1.0.4.apk \
 *     --out pideck-mobile-update.json
 *
 * Verify a manifest against the APK before uploading:
 *   node .../makeUpdateManifest.mjs --verify pideck-mobile-update.json --apk <apk>
 */
import { createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const DEFAULT_TRUSTED_HOSTS = [
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
  "apps.apple.com",
  "itunes.apple.com",
  "testflight.apple.com",
];

const MAX_APK_BYTES = 300 * 1024 * 1024;
const MAX_VERSION_CODE = 2_100_000_000;
const VERSION_PATTERN = /^\d{1,4}(\.\d{1,4}){0,3}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const APP_STORE_HOSTS = new Set(["apps.apple.com", "itunes.apple.com"]);
const TEST_FLIGHT_HOSTS = new Set(["testflight.apple.com"]);
const IOS_ROUTES = new Set(["app-store", "test-flight"]);

const HELP = `
Usage: makeUpdateManifest.mjs [options]

Android:
  --apk <path>             APK to hash (size + sha256 are computed, never typed by hand)
  --apk-url <https url>    Download URL for that exact APK (required with --apk)
  --version-name <x.y.z>   Android versionName (required with --apk)
  --version-code <n>       Android versionCode (required with --apk)

iOS (all optional; iOS installs only through App Store/TestFlight):
  --ios-version <x.y.z>    App Store version
  --ios-build <n>          Build number
  --ios-route <route>      app-store | test-flight (must match the store URL host)
  --store-url <https url>  apps.apple.com / itunes.apple.com, or testflight.apple.com

Common:
  --notes <text>           Release notes as one string
  --notes-file <path>      Release notes from a file
  --notes-json <path>      Locale map, e.g. {"zh-CN":"...","en-US":"..."}
  --lang <locale>          Locale used with --notes/--notes-file (default zh-CN)
  --extra-host <host>      Extra trusted host (repeatable, for self-hosted feeds)
  --appId <id>             Application id (default com.pideck.mobile)
  --channel <name>         Channel label (default stable)
  --generated-at <iso>     Pin generatedAt instead of "now"
  --out <path>             Write JSON to a file instead of stdout
  --verify <path>          Validate an existing manifest (exit 1 on problems)
  -h, --help
`;

function fail(message) {
  process.stderr.write(`error: ${message}\n`);
  process.exit(1);
}

function parsePositiveInt(raw, label) {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) fail(`${label} must be a positive integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) fail(`${label} must be a positive integer`);
  if (value > MAX_VERSION_CODE) fail(`${label} must be at most ${MAX_VERSION_CODE}`);
  return value;
}

function isTrustedHttpsUrl(raw, hosts) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  return hosts.includes(url.hostname.toLowerCase());
}

function isStoreHttpsUrl(raw, route) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  if (route === "app-store") return APP_STORE_HOSTS.has(host);
  if (route === "test-flight") return TEST_FLIGHT_HOSTS.has(host);
  return false;
}

function validateNotes(notes, where) {
  if (notes === undefined) return;
  if (typeof notes === "string") return;
  if (notes && typeof notes === "object" && !Array.isArray(notes)) {
    for (const [locale, text] of Object.entries(notes)) {
      if (typeof text !== "string" || text.trim() === "") {
        throw new Error(`${where}.notes[${locale}] must be a non-empty string`);
      }
    }
    return;
  }
  throw new Error(`${where}.notes must be a string or a locale map`);
}

function validateManifest(manifest, hosts) {
  const problems = [];
  const check = (condition, message) => {
    if (!condition) problems.push(message);
  };

  check(manifest.schema === 1, "schema must be 1");
  check(typeof manifest.appId === "string" && manifest.appId.length > 0, "appId is required");

  const android = manifest.android;
  if (android !== undefined) {
    check(VERSION_PATTERN.test(android.versionName ?? ""), "android.versionName is not a dotted version");
    check(Number.isInteger(android.versionCode) && android.versionCode > 0 && android.versionCode <= MAX_VERSION_CODE, `android.versionCode must be a positive integer no greater than ${MAX_VERSION_CODE}`);
    check(isTrustedHttpsUrl(android.url ?? "", hosts), "android.url must be an HTTPS URL on a trusted host (see --extra-host)");
    check(SHA256_PATTERN.test(android.sha256 ?? ""), "android.sha256 must be 64 lowercase hex characters");
    check(Number.isInteger(android.size) && android.size > 0, "android.size must be a positive integer");
    check(!(android.size > MAX_APK_BYTES), "android.size exceeds the 300 MB download limit");
    try {
      validateNotes(android.notes, "android");
    } catch (error) {
      problems.push(error.message);
    }
  }

  const ios = manifest.ios;
  if (ios !== undefined) {
    check(VERSION_PATTERN.test(ios.versionName ?? ""), "ios.versionName is not a dotted version");
    check(ios.build === undefined || (Number.isInteger(ios.build) && ios.build > 0 && ios.build <= MAX_VERSION_CODE), `ios.build must be a positive integer no greater than ${MAX_VERSION_CODE}`);
    check(IOS_ROUTES.has(ios.route), "ios.route must be app-store or test-flight");
    check(isStoreHttpsUrl(ios.url ?? "", ios.route), "ios.url must match ios.route: apps.apple.com / itunes.apple.com for app-store, testflight.apple.com for test-flight");
    try {
      validateNotes(ios.notes, "ios");
    } catch (error) {
      problems.push(error.message);
    }
  }

  check(android !== undefined || ios !== undefined, "manifest must describe at least one platform");
  return problems;
}

async function readApk(path) {
  const info = await stat(path);
  if (!info.isFile()) fail(`--apk ${path} is not a file`);
  if (info.size > MAX_APK_BYTES) fail(`--apk is larger than the 300 MB update limit`);
  const hash = createHash("sha256");
  hash.update(await readFile(path));
  return { size: info.size, sha256: hash.digest("hex") };
}

async function readNotes(options) {
  if (options["notes-json"]) {
    let parsed;
    try {
      parsed = JSON.parse(await readFile(resolve(options["notes-json"]), "utf8"));
    } catch (error) {
      fail(`--notes-json could not be read as JSON: ${error.message}`);
    }
    try {
      validateNotes(parsed, "notes-json");
    } catch (error) {
      fail(error.message);
    }
    return parsed;
  }
  const inline = options.notes;
  const fromFile = options["notes-file"]
    ? (await readFile(resolve(options["notes-file"]), "utf8")).trim()
    : undefined;
  const text = (inline ?? fromFile ?? "").trim();
  if (!text) return undefined;
  return { [options.lang]: text };
}

async function main() {
  const { values } = parseArgs({
    options: {
      apk: { type: "string" },
      "apk-url": { type: "string" },
      "version-name": { type: "string" },
      "version-code": { type: "string" },
      "ios-version": { type: "string" },
      "ios-build": { type: "string" },
      "ios-route": { type: "string" },
      "store-url": { type: "string" },
      notes: { type: "string" },
      "notes-file": { type: "string" },
      "notes-json": { type: "string" },
      lang: { type: "string", default: "zh-CN" },
      "extra-host": { type: "string", multiple: true },
      appId: { type: "string", default: "com.pideck.mobile" },
      channel: { type: "string", default: "stable" },
      "generated-at": { type: "string" },
      out: { type: "string" },
      verify: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: false,
  });

  if (values.help) {
    process.stdout.write(HELP);
    return;
  }

  const hosts = [...DEFAULT_TRUSTED_HOSTS, ...(values["extra-host"] ?? []).map((host) => host.toLowerCase())];

  if (values.verify) {
    let manifest;
    try {
      manifest = JSON.parse(await readFile(resolve(values.verify), "utf8"));
    } catch (error) {
      fail(`--verify ${values.verify} is not valid JSON: ${error.message}`);
    }
    const problems = validateManifest(manifest, hosts);
    if (values.apk && manifest.android) {
      const actual = await readApk(values.apk);
      if (actual.sha256 !== manifest.android.sha256) {
        problems.push(`android.sha256 does not match ${values.apk}`);
      }
      if (actual.size !== manifest.android.size) {
        problems.push(`android.size does not match ${values.apk}`);
      }
    }
    if (problems.length > 0) {
      process.stderr.write(`${problems.map((problem) => `- ${problem}`).join("\n")}\n`);
      process.exit(1);
    }
    process.stderr.write(`ok: ${values.verify} is a valid manifest\n`);
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    return;
  }

  const manifest = {
    schema: 1,
    appId: values.appId,
    channel: values.channel,
    generatedAt: values["generated-at"] ?? new Date().toISOString(),
  };

  const androidRequested = Boolean(values.apk || values["apk-url"] || values["version-name"] || values["version-code"]);
  if (androidRequested) {
    if (!values.apk) fail("--apk is required to build the Android entry");
    if (!values["apk-url"]) fail("--apk-url is required to build the Android entry");
    if (!values["version-name"]) fail("--version-name is required to build the Android entry");
    const versionCode = parsePositiveInt(values["version-code"], "--version-code");
    if (versionCode === undefined) fail("--version-code is required to build the Android entry");
    const notes = await readNotes(values);
    manifest.android = {
      versionName: values["version-name"],
      versionCode,
      url: values["apk-url"],
      ...(await readApk(resolve(values.apk))),
      ...(notes ? { notes } : {}),
    };
  }

  const iosRequested = Boolean(values["ios-version"] || values["store-url"]);
  if (iosRequested) {
    if (!values["ios-version"]) fail("--ios-version is required to build the iOS entry");
    if (!values["store-url"]) fail("--store-url is required to build the iOS entry");
    const route = values["ios-route"] ?? "app-store";
    if (route !== "app-store" && route !== "test-flight") {
      fail("--ios-route must be app-store or test-flight");
    }
    if (!isStoreHttpsUrl(values["store-url"], route)) {
      fail("--store-url must match --ios-route: apps.apple.com / itunes.apple.com for app-store, testflight.apple.com for test-flight");
    }
    const notes = await readNotes(values);
    manifest.ios = {
      versionName: values["ios-version"],
      ...(values["ios-build"] === undefined
        ? {}
        : { build: parsePositiveInt(values["ios-build"], "--ios-build") }),
      route,
      url: values["store-url"],
      ...(notes ? { notes } : {}),
    };
  }

  const problems = validateManifest(manifest, hosts);
  if (problems.length > 0) {
    process.stderr.write(`${problems.map((problem) => `- ${problem}`).join("\n")}\n`);
    process.exit(1);
  }

  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  if (values.out) {
    await writeFile(resolve(values.out), json, "utf8");
    const apk = manifest.android
      ? ` android=${manifest.android.versionName}(${manifest.android.versionCode}) size=${manifest.android.size} sha256=${manifest.android.sha256}`
      : "";
    process.stderr.write(`wrote ${values.out}${apk}\n`);
    return;
  }
  process.stdout.write(json);
}

await main();
