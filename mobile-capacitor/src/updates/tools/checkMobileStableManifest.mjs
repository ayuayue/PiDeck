#!/usr/bin/env node
/**
 * Strictly verify a mobile-stable manifest before it is mirrored onto a desktop Release.
 *
 * Installed 1.0.4 clients read `/releases/latest/download/pideck-mobile-update.json`, so both
 * release workflows copy the mobile-stable manifest byte-for-byte into the latest desktop
 * release. That bridge is only safe if the bytes describe this project's stable Android channel
 * and point at an immutable `mobile-v<version>` APK: a copied manifest must never send an old
 * client to another repository or tag. This check is therefore stricter than the runtime
 * validator and is shared by both workflows.
 *
 *   node mobile-capacitor/src/updates/tools/checkMobileStableManifest.mjs \
 *     pideck-mobile-update.json [--version-name 1.0.5] [--version-code 6]
 *
 * Exits 1 and lists every problem when the manifest does not match the stable contract.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const CANONICAL_REPO = "ayuayue/PiDeck";
const APP_ID = "com.pideck.mobile";
const CHANNEL = "stable";
const MAX_APK_BYTES = 300 * 1024 * 1024;
const MAX_VERSION_CODE = 2_100_000_000;
const VERSION_PATTERN = /^\d{1,4}(\.\d{1,4}){0,3}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expectedApkUrl(versionName) {
  return `https://github.com/${CANONICAL_REPO}/releases/download/mobile-v${versionName}/PiDeck-Mobile-${versionName}.apk`;
}

function checkManifest(manifest, expected) {
  const problems = [];
  if (!isPlainObject(manifest)) {
    return ["manifest must be a JSON object"];
  }
  if (manifest.schema !== 1) problems.push("schema must be 1");
  if (manifest.appId !== APP_ID) problems.push(`appId must be ${APP_ID}`);
  if (manifest.channel !== CHANNEL) problems.push(`channel must be ${CHANNEL}`);
  if (!isPlainObject(manifest.android)) {
    problems.push("android must be an object");
    return problems;
  }

  const android = manifest.android;
  const versionName = android.versionName;
  if (typeof versionName !== "string" || !VERSION_PATTERN.test(versionName)) {
    problems.push("android.versionName must look like 1.0.5");
  }
  const versionCode = android.versionCode;
  if (!Number.isSafeInteger(versionCode) || versionCode <= 0 || versionCode > MAX_VERSION_CODE) {
    problems.push(`android.versionCode must be an integer between 1 and ${MAX_VERSION_CODE}`);
  }
  if (typeof android.url !== "string" || !VERSION_PATTERN.test(versionName ?? "")) {
    problems.push("android.url must be a string and versionName must be valid");
  } else if (android.url !== expectedApkUrl(versionName)) {
    problems.push(
      `android.url must be ${expectedApkUrl(versionName)} (immutable mobile-v${versionName} APK)`,
    );
  }
  if (typeof android.sha256 !== "string" || !SHA256_PATTERN.test(android.sha256)) {
    problems.push("android.sha256 must be 64 lowercase hex characters");
  }
  if (
    !Number.isSafeInteger(android.size) ||
    android.size <= 0 ||
    android.size > MAX_APK_BYTES
  ) {
    problems.push(`android.size must be an integer between 1 and ${MAX_APK_BYTES}`);
  }

  if (expected.versionName !== undefined && versionName !== expected.versionName) {
    problems.push(`android.versionName is ${JSON.stringify(versionName)}, expected ${expected.versionName}`);
  }
  if (expected.versionCode !== undefined && versionCode !== expected.versionCode) {
    problems.push(`android.versionCode is ${JSON.stringify(versionCode)}, expected ${expected.versionCode}`);
  }
  return problems;
}

function main() {
  const { values, positionals } = parseArgs({
    options: {
      "version-name": { type: "string" },
      "version-code": { type: "string" },
    },
    allowPositionals: true,
  });
  if (positionals.length !== 1) {
    process.stderr.write(
      "error: need exactly one manifest path\n" +
        "usage: checkMobileStableManifest.mjs <manifest.json> [--version-name x.y.z] [--version-code n]\n",
    );
    process.exit(1);
  }

  const expected = { versionName: values["version-name"] };
  if (values["version-code"] !== undefined) {
    if (!/^\d+$/.test(values["version-code"])) {
      process.stderr.write("error: --version-code must be a positive integer\n");
      process.exit(1);
    }
    expected.versionCode = Number(values["version-code"]);
  }

  const path = resolve(positionals[0]);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    process.stderr.write(`error: cannot read ${path}: ${error.message}\n`);
    process.exit(1);
  }

  const problems = checkManifest(manifest, expected);
  if (problems.length > 0) {
    for (const problem of problems) process.stderr.write(`error: ${problem}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `ok: ${path} android ${manifest.android.versionName} (${manifest.android.versionCode})\n`,
  );
}

main();
