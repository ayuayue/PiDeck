#!/usr/bin/env node
/**
 * Real-device acceptance for the PiDeck Mobile updater.
 *
 * What it proves (no bridge mocking):
 *   1. The native AppUpdater plugin really downloads a build over HTTPS from a source the
 *      WebView can reach, verifies the pinned size + SHA-256 + package + versionCode +
 *      signing certificate, and hands the APK to the Android package installer.
 *   2. Every rejection path fails for the intended reason: plain HTTP, bad digest/size
 *      parameters, truncated body, corrupted body, wrong signer, same version, version
 *      mismatch, plus a real relative 302 that resolves to the target APK and two adversarial
 *      302s (a non-allowlisted local hostname and an HTTPS-to-HTTP downgrade) that must be
 *      refused by the native policy before any socket is opened.
 *   3. The production UI path works end to end: a build whose *web bundle* was compiled with
 *      a test feed (VITE_PIDECK_UPDATE_FEED) reads that feed through the Capacitor native
 *      feed bridge, renders "Version X is available", downloads on the user's tap, opens the
 *      system installer, and the real "Update" confirmation changes the installed
 *      versionCode.
 *
 * The test source is a local static HTTP server exposed through a throw-away Cloudflare quick
 * tunnel (HTTPS), or - with --local-https (the default) - a short-lived HTTPS listener bound
 * only to 127.0.0.1 that the AVD reaches through its 10.0.2.2 host alias. The tunnel is spawned
 * by this script with its own config/log/pidfile; it never touches another cloudflared process.
 * If a release feed is already reachable the script can be pointed at it instead
 * (--tunnel-url / --feed-url).
 *
 * Everything the run creates is its own: it only deletes directories that did not exist when
 * it started, and it restores every source file it touched (the pre-run snapshot's exact bytes,
 * never `git restore` - the user may have uncommitted edits there).
 *
 * It temporarily bumps mobile-capacitor/android/app/build.gradle to build the baseline and
 * target APKs, then restores the exact original bytes (never `git restore` - the user may have
 * uncommitted edits there). Web assets are rebuilt without the test env when the run ends.
 *
 * Usage:
 *   node mobile-capacitor/e2e-native/updater-acceptance.mjs
 *   node mobile-capacitor/e2e-native/updater-acceptance.mjs --keep-installed
 *   node mobile-capacitor/e2e-native/updater-acceptance.mjs --no-build \
 *       --target-apk <derived>/target.apk --baseline-apk <derived>/baseline-testfeed.apk
 *
 * Prerequisites:
 *   - One booted emulator (`adb devices`), or --serial. Physical phones are refused unless
 *     --allow-physical is passed.
 *   - .alma/mobile-toolchain (JDK 21, Android SDK, gradle-home, gradle 9.8.2).
 *   - cloudflared on PATH or CLOUDFLARED=<path>.
 *   - playwright installed in the repo root node_modules.
 *
 * Exit code 0 only when every recorded case passed; the report is written either way.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request as httpsRequest } from "node:https";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import {
  PathSnapshot,
  deliveryMismatch,
  deriveTestVersions,
  parseArgs,
  readGradleVersions,
  resolveDelivery,
  scanApkForNeedles,
  sha256File,
} from "./updater-acceptance-lib.mjs";
import {
  LOCAL_HTTPS_HOST,
  LOCAL_HTTPS_PORT,
  LOCAL_HTTPS_UNLISTED_HOST,
  LOOPBACK_BIND_ADDRESS,
  debugTrustFilesAreDebugOnly,
  generateTestCertificate,
  installDebugTrust,
  removeTestCertificate,
  startLocalHttps,
} from "./local-https.mjs";
import {
  HEALTH_BODY,
  HEALTH_PATH,
  HTTP_DOWNGRADE_MESSAGE,
  REDIRECT_HTTP_DOWNGRADE_PATH,
  REDIRECT_RELATIVE_PATH,
  REDIRECT_UNLISTED_HOST_PATH,
  TARGET_PATH,
  classifyUpdateRejection,
  createFixtureServer,
  redirectPlan,
  unlistedHostMessage,
} from "./fixture-server.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const MOBILE = join(REPO, "mobile-capacitor");
const ANDROID = join(MOBILE, "android");
const ANDROID_APP = join(ANDROID, "app");
const GRADLE_FILE = join(ANDROID_APP, "build.gradle");
// The local-HTTPS run writes its temporary CA trust here and nowhere else. This is normally
// absent, so PathSnapshot restores it by removing the directory.
const ANDROID_DEBUG_SOURCE = join(ANDROID_APP, "src", "debug");
const ASSETS = join(ANDROID_APP, "src", "main", "assets", "public");
const DIST = join(MOBILE, "dist");
const DEBUG_APK = join(ANDROID, "app", "build", "outputs", "apk", "debug", "app-debug.apk");
const TOOLCHAIN = join(REPO, ".alma", "mobile-toolchain");
const JDK_HOME = join(TOOLCHAIN, "zulu21.54.201-ca-jdk21.0.13.1-win_x64");
const PROJECT_SDK = join(TOOLCHAIN, "sdk");
const GRADLE_HOME = join(TOOLCHAIN, "gradle-home");
const GRADLE_BIN = join(TOOLCHAIN, "gradle-9.8.2", "bin", "gradle.bat");
const CLOUDFLARED =
  process.env.CLOUDFLARED ?? "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe";
const PACKAGE = "com.pideck.mobile";
const DEFAULT_FEED =
  "https://github.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck-mobile-update.json";

const HELP =
  "node mobile-capacitor/e2e-native/updater-acceptance.mjs " +
  "[--serial <id>] [--keep-installed] [--no-build] [--target-apk <path>] " +
  "[--baseline-apk <path>] [--delivery-apk <path>] [--local-https] [--quick-tunnel] " +
  "[--tunnel-url <https://...>] [--feed-url <https://...>] [--keep-tunnel]\n" +
  `default source: local HTTPS on ${LOOPBACK_BIND_ADDRESS}:${LOCAL_HTTPS_PORT} as https://${LOCAL_HTTPS_HOST} ` +
  "(loopback only; the AVD aliases 10.0.2.2 to the host loopback, no public tunnel); " +
  "--quick-tunnel opts into the Cloudflare quick tunnel";

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  log(HELP);
  process.exit(0);
}
const serial = opts.serial ?? process.env.PIDECK_ANDROID_SERIAL ?? "emulator-5590";
const projectVersions = readGradleVersions(readFileSync(GRADLE_FILE, "utf8"));
// Strictly increasing temporary test versions. They are never a production release and the
// project version is restored byte-for-byte when the run ends.
const derivedVersions = deriveTestVersions(projectVersions);
const BASELINE = derivedVersions.baseline;
const TARGET = derivedVersions.target;
const deliveryPlan = resolveDelivery({
  repo: REPO,
  versionName: projectVersions.versionName,
  override: opts.deliveryApk,
});
const DELIVERY_APK = deliveryPlan.path;
const workspace = resolve(
  opts.workspace ?? join(REPO, ".alma", `updater-e2e-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`),
);
const dirs = {
  evidence: join(workspace, "evidence"),
  logs: join(workspace, "logs"),
  apks: join(workspace, "apks"),
  server: join(workspace, "server"),
  tmp: join(workspace, "tmp"),
};
const adbPath = opts.adb ?? join(PROJECT_SDK, "platform-tools", "adb.exe");

let adbHttpPort = null;
let fixtureServer = null;
let tunnel = null;
let localHttps = null;
let localHttpsCertificate = null;
let localHttpsTrustInstalled = false;
let source = null;
const httpsRequests = [];
let serverRoot = dirs.server;
// Directories that did not exist before this run. Cleanup removes only these, so a reused
// --workspace (or another agent's files in a shared one) is never deleted.
let ownedDirs = [];
let backupRootExisted = false;
let device = null;
let page = null;
let deviceReady = false;
let screenshotIndex = 0;
let originalGradle = null;
let delivery = null;
let snapshot = null;
let snapshotRestored = false;
const cases = [];
const notes = [];
const artifacts = {
  builds: [],
  tunnel: null,
  feed: null,
  defaultFeed: null,
  buildScans: [],
  requestLedger: null,
};
const requests = [];

// --------------------------------------------------------------------------- utilities

function log(message) {
  process.stdout.write(`${message}\n`);
}

function q(value) {
  return `"${String(value).replace(/"/g, '\\"')}"`;
}

function ensureDir(path) {
  mkdirSync(path, { recursive: true });
}

function bytesOf(path) {
  return statSync(path).size;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeoutMs ?? 600000,
    env: { ...process.env, ...options.env },
    cwd: options.cwd ?? REPO,
    shell: options.shell ?? false,
  });
  if (result.error) throw result.error;
  if (options.logPath) {
    writeFileSync(options.logPath, `${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  }
  if (result.status !== 0 && !options.allowFailure) {
    const tail = `${result.stderr ?? ""}`.trim().split(/\r?\n/).slice(-12).join("\n");
    throw new Error(
      `${command} ${args.join(" ")} exited ${result.status}\n${tail}`,
    );
  }
  return result;
}

function runShell(commandLine, options = {}) {
  const result = spawnSync(commandLine, {
    shell: true,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeoutMs ?? 600000,
    env: { ...process.env, ...options.env },
    cwd: options.cwd ?? REPO,
  });
  if (result.error) throw result.error;
  if (options.logPath) {
    writeFileSync(options.logPath, `${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  }
  if (result.status !== 0 && !options.allowFailure) {
    const tail = `${result.stderr ?? ""}`.trim().split(/\r?\n/).slice(-12).join("\n");
    throw new Error(`${commandLine} exited ${result.status}\n${tail}`);
  }
  return result;
}

function adb(args, options = {}) {
  const result = spawnSync(adbPath, ["-s", serial, ...args], {
    encoding: options.binary ? null : "utf8",
    maxBuffer: 128 * 1024 * 1024,
    timeout: options.timeoutMs ?? 180000,
    env: process.env,
  });
  if (result.error) throw result.error;
  if (options.binary) {
    if (result.status !== 0) {
      throw new Error(`adb ${args.join(" ")} exited ${result.status}`);
    }
    return result.stdout;
  }
  const stdout = result.stdout ?? "";
  const stderr = `${result.stderr ?? ""}`;
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(`adb ${args.join(" ")} exited ${result.status}: ${stderr.trim()}`);
  }
  return { status: result.status, stdout, stderr };
}

function record(entry) {
  const item = { id: cases.length + 1, ...entry };
  cases.push(item);
  log(
    `${item.pass ? "PASS" : "FAIL"} ${item.id}. ${item.title}` +
      (item.pass ? "" : `\n      expected: ${item.expected}\n      actual: ${item.actual}`),
  );
  return item;
}

/** The exact status/path/bytes triple for each request, in arrival order. */
function requestLedger(entries) {
  return entries.map((entry) => ({ path: entry.path, status: entry.status, bytes: entry.bytes }));
}

function hostOf(entry) {
  return String(entry.host ?? "").split(":")[0];
}

/**
 * Wait until the request log for a window stops changing and every entry has a final status
 * and byte count, then return it. Without this the assertion races the fixture's own write of
 * the closing `bytes` value and can pass or fail on timing.
 */
async function settledRequests(mark, { timeoutMs = 20000, quietMs = 400 } = {}) {
  const started = Date.now();
  let signature = "";
  let stableSince = Date.now();
  for (;;) {
    const window = httpsRequests.slice(mark);
    const next = JSON.stringify(window);
    const pending = window.some((entry) => entry.status === null || entry.bytes === null);
    if (next !== signature) {
      signature = next;
      stableSince = Date.now();
    } else if (!pending && Date.now() - stableSince >= quietMs) {
      return window;
    }
    if (Date.now() - started >= timeoutMs) return window;
    await sleep(100);
  }
}

function labelsOf(scan) {
  return [...new Set(scan.hits.map((hit) => hit.label))].sort();
}

function scanEvidence(scan) {
  return { entries: scan.entries, labels: labelsOf(scan), hits: scan.hits.slice(0, 12), skipped: scan.skipped };
}

async function shot(name, { adbShot = false } = {}) {
  screenshotIndex += 1;
  const file = join(dirs.evidence, `${String(screenshotIndex).padStart(2, "0")}-${name}.png`);
  if (adbShot) {
    writeFileSync(file, adb(["exec-out", "screencap", "-p"], { binary: true }));
  } else if (page) {
    await page.screenshot({ path: file });
  }
  return file;
}

async function pageShot(name) {
  screenshotIndex += 1;
  const file = join(dirs.evidence, `${String(screenshotIndex).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path: file });
  return file;
}

// --------------------------------------------------------------------------- APK tooling

function buildToolsDir() {
  const root = join(PROJECT_SDK, "build-tools");
  const versions = readdirSync(root)
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .sort((a, b) => {
      const pa = a.split(".").map(Number);
      const pb = b.split(".").map(Number);
      return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
    });
  if (!versions.length) throw new Error(`No build-tools under ${root}`);
  return join(root, versions[versions.length - 1]);
}

function apkInfo(path) {
  const aapt = join(buildToolsDir(), "aapt.exe");
  if (!existsSync(aapt)) throw new Error(`aapt missing: ${aapt}`);
  const result = run(aapt, ["dump", "badging", path], { allowFailure: true });
  const text = result.stdout ?? "";
  const code = /versionCode='(\d+)'/.exec(text);
  const name = /versionName='([^']*)'/.exec(text);
  const pkg = /package: name='([^']*)'/.exec(text);
  const apksigner = join(buildToolsDir(), "apksigner.bat");
  // Cap the JVM heap: apksigner's 1 GB default can fail to reserve virtual space when the
  // host is under memory pressure (emulator + Gradle daemons), which used to yield a null signer.
  const certs = runShell(`${q(apksigner)} -JXmx256M verify --print-certs ${q(path)}`, {
    env: androidBuildEnv(),
    allowFailure: true,
  });
  const signer = /SHA-256 digest: ([0-9a-f]{64})/i.exec(certs.stdout ?? "")?.[1];
  if (!signer) {
    throw new Error(
      `apksigner produced no signer for ${path}: status=${certs.status} ` +
        `stdout=${JSON.stringify((certs.stdout ?? "").slice(0, 300))} ` +
        `stderr=${JSON.stringify((certs.stderr ?? "").slice(0, 300))}`,
    );
  }
  return {
    path,
    size: bytesOf(path),
    sha256: sha256File(path),
    packageName: pkg?.[1] ?? null,
    versionCode: code ? Number(code[1]) : null,
    versionName: name?.[1] ?? null,
    signerSha256: signer?.toLowerCase() ?? null,
  };
}

function fileDigest(path) {
  return { path, size: bytesOf(path), sha256: sha256File(path) };
}

function resignApk(input, output, keystore) {
  const keytool = join(JDK_HOME, "bin", "keytool.exe");
  const apksigner = join(buildToolsDir(), "apksigner.bat");
  if (!existsSync(keystore)) {
    run(keytool, [
      "-genkeypair",
      "-keystore", keystore,
      "-alias", "othersigner",
      "-storepass", "android",
      "-keypass", "android",
      "-keyalg", "RSA",
      "-keysize", "2048",
      "-validity", "365",
      "-dname", "CN=Updater Acceptance Test, O=Test, C=US",
    ]);
  }
  runShell(
    `${q(apksigner)} sign --ks ${q(keystore)} --ks-pass pass:android --key-pass pass:android --ks-key-alias othersigner --out ${q(output)} ${q(input)}`,
    { env: androidBuildEnv(), allowFailure: false },
  );
  return apkInfo(output);
}

// --------------------------------------------------------------------------- builds

function androidBuildEnv(extra = {}) {
  return {
    ...process.env,
    JAVA_HOME: JDK_HOME,
    ANDROID_HOME: PROJECT_SDK,
    ANDROID_SDK_ROOT: PROJECT_SDK,
    GRADLE_USER_HOME: GRADLE_HOME,
    PATH: `${join(JDK_HOME, "bin")};${process.env.PATH ?? ""}`,
    ...extra,
  };
}

function buildWeb({ feedUrl, hosts }) {
  const vite = join(MOBILE, "node_modules", "vite", "bin", "vite.js");
  if (!existsSync(vite)) throw new Error(`vite not installed at ${vite}`);
  const env = { ...process.env };
  if (feedUrl) {
    env.VITE_PIDECK_UPDATE_FEED = feedUrl;
    env.VITE_PIDECK_UPDATE_HOSTS = hosts.join(",");
  } else {
    delete env.VITE_PIDECK_UPDATE_FEED;
    delete env.VITE_PIDECK_UPDATE_HOSTS;
  }
  run(process.execPath, [vite, "build"], {
    cwd: MOBILE,
    env,
    logPath: join(dirs.logs, feedUrl ? "vite-testfeed.log" : "vite-clean.log"),
  });
}

function capCopy() {
  const cli = join(MOBILE, "node_modules", "@capacitor", "cli", "bin", "capacitor");
  if (!existsSync(cli)) throw new Error(`Capacitor CLI not installed at ${cli}`);
  // Capacitor copies over the existing folder without pruning files whose hashes changed,
  // so a stale bundle from an earlier build could survive. Start from an empty web dir.
  rmSync(join(ANDROID, "app", "src", "main", "assets", "public"), {
    recursive: true,
    force: true,
  });
  run(process.execPath, [cli, "copy", "android"], {
    cwd: MOBILE,
    logPath: join(dirs.logs, "cap-copy.log"),
  });
}

function withGradleVersion(versionCode, versionName, fn) {
  if (originalGradle === null) originalGradle = readFileSync(GRADLE_FILE, "utf8");
  const next = originalGradle
    .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
    .replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);
  if (next === originalGradle) throw new Error("build.gradle version fields were not rewritten");
  writeFileSync(GRADLE_FILE, next);
  try {
    return fn();
  } finally {
    writeFileSync(GRADLE_FILE, originalGradle);
    if (readFileSync(GRADLE_FILE, "utf8") !== originalGradle) {
      throw new Error("build.gradle restore did not converge");
    }
    log("restored mobile-capacitor/android/app/build.gradle");
  }
}

function assembleDebug(logName, extraEnv) {
  if (!existsSync(GRADLE_BIN)) throw new Error(`gradle missing: ${GRADLE_BIN}`);
  return runShell(
    `${q(GRADLE_BIN)} --offline -p ${q(ANDROID)} assembleDebug --console=plain`,
    { env: androidBuildEnv(extraEnv), logPath: join(dirs.logs, logName), timeoutMs: 900000 },
  );
}

function buildApk({ versionCode, versionName, output, logName, updateHosts }) {
  const assemble = () => {
    // AppUpdaterPlugin's native allow-list is compiled in: the same hosts the WebView bundle
    // was built with must reach Gradle, or the downloaded APK would be refused as untrusted.
    assembleDebug(logName, updateHosts ? { PIDECK_UPDATE_HOSTS: updateHosts.join(",") } : undefined);
    const apk = join(ANDROID, "app", "build", "outputs", "apk", "debug", "app-debug.apk");
    if (!existsSync(apk)) throw new Error(`gradle produced no APK at ${apk}`);
    copyFileSync(apk, output);
  };
  // A rebuild of the version already in build.gradle must not rewrite the file at all.
  const current = readGradleVersions(
    originalGradle ?? readFileSync(GRADLE_FILE, "utf8"),
  );
  if (current.versionCode === versionCode && current.versionName === versionName) {
    assemble();
  } else {
    withGradleVersion(versionCode, versionName, assemble);
  }
  const info = apkInfo(output);
  return info;
}

// --------------------------------------------------------------------------- server + tunnel

async function startServer() {
  ensureDir(serverRoot);
  fixtureServer = createFixtureServer({ root: serverRoot, log: requests });
  const address = await fixtureServer.listen({ port: 0, host: LOOPBACK_BIND_ADDRESS });
  adbHttpPort = address.port;
  log(`local test server: http://${LOOPBACK_BIND_ADDRESS}:${adbHttpPort} -> ${serverRoot}`);
  return adbHttpPort;
}

/** Redirect fixtures are same-origin, so they are configured once the source host is known. */
function configureRedirectFixtures() {
  if (!fixtureServer) throw new Error("redirect fixtures need the fixture server");
  if (source.mode !== "local-https") {
    // Tunnel and plain-HTTP sources keep the direct-APK feed; only the local mode owns the
    // local-only adversarial hosts.
    notes.push("redirect fixtures: none (only local HTTPS serves the redirect matrix)");
    return null;
  }
  const plan = redirectPlan({
    host: source.host,
    unlistedHost: LOCAL_HTTPS_UNLISTED_HOST,
    port: LOCAL_HTTPS_PORT,
  });
  fixtureServer.setRedirects(plan);
  notes.push(`redirect fixtures: ${JSON.stringify(plan)}`);
  return plan;
}

async function startLocalHttpsSource() {
  assertPristineSourceTree();
  localHttpsCertificate = generateTestCertificate({
    dir: join(dirs.tmp, "local-https"),
    host: LOCAL_HTTPS_HOST,
  });
  notes.push(
    `test CA ${localHttpsCertificate.caCertPath} sha256=${localHttpsCertificate.caCertSha256} ` +
      `(${localHttpsCertificate.san}, openssl ${localHttpsCertificate.openssl})`,
  );
  // Certificate first, then the port: if 443 is taken the run fails here, before any source
  // rewrite or build, and the CA files are removed again.
  try {
    localHttps = await startLocalHttps({
      targetPort: adbHttpPort,
      port: LOCAL_HTTPS_PORT,
      host: LOCAL_HTTPS_HOST,
      bindAddress: LOOPBACK_BIND_ADDRESS,
      certificate: localHttpsCertificate,
      requestLog: httpsRequests,
    });
  } catch (error) {
    removeTestCertificate(localHttpsCertificate);
    localHttpsCertificate = null;
    throw error;
  }
  const bound = localHttps.bound;
  record({
    title: `short-lived HTTPS listener really bound ${LOOPBACK_BIND_ADDRESS}:${LOCAL_HTTPS_PORT}, never 0.0.0.0`,
    expected: `actual bound address ${LOOPBACK_BIND_ADDRESS}:${LOCAL_HTTPS_PORT} (the AVD aliases 10.0.2.2 to host loopback), SAN DNS:${LOCAL_HTTPS_HOST}`,
    actual: JSON.stringify({
      bound,
      bindRequested: LOOPBACK_BIND_ADDRESS,
      url: localHttps.url,
      san: localHttpsCertificate.san,
      proxy: `http://${LOOPBACK_BIND_ADDRESS}:${adbHttpPort}`,
    }),
    pass:
      bound.address === LOOPBACK_BIND_ADDRESS &&
      bound.address !== "0.0.0.0" &&
      bound.address !== "::" &&
      bound.port === LOCAL_HTTPS_PORT &&
      localHttps.bindAddress === LOOPBACK_BIND_ADDRESS &&
      localHttpsCertificate.san.includes(`DNS:${LOCAL_HTTPS_HOST}`),
  });
  record({
    title: `certificate does not cover the adversarial host ${LOCAL_HTTPS_UNLISTED_HOST}`,
    expected: `SAN excludes ${LOCAL_HTTPS_UNLISTED_HOST}, so a redirect there can only fail through the native policy`,
    actual: localHttpsCertificate.san,
    pass: !localHttpsCertificate.san.includes(LOCAL_HTTPS_UNLISTED_HOST),
  });
  // Prove the finished chain with the generated CA before spending build minutes.
  const probe = await httpsLoopbackProbe();
  record({
    title: `loopback TLS handshake verifies against the generated CA and proxies ${HEALTH_PATH}`,
    expected: "status 200, body ok, certificate authorized, TLSv1.3 or TLSv1.2",
    actual: JSON.stringify(probe),
    pass:
      probe.status === 200 &&
      probe.body === "ok" &&
      probe.authorized === true &&
      /^TLSv1\.[23]$/.test(String(probe.protocol)),
  });
  const wrongName = await httpsLoopbackProbe({ servername: LOCAL_HTTPS_UNLISTED_HOST });
  record({
    title: `the non-allowlisted host ${LOCAL_HTTPS_UNLISTED_HOST} cannot even complete TLS`,
    expected: "hostname verification failure; the certificate covers only the allowed host",
    actual: JSON.stringify(wrongName),
    pass:
      typeof wrongName.error === "string" &&
      wrongName.status === undefined &&
      /altname|certificate|hostname/i.test(wrongName.error),
  });
  return {
    mode: "local-https",
    url: localHttps.url,
    host: LOCAL_HTTPS_HOST,
    port: bound.port,
    bind: bound,
    caCertSha256: localHttpsCertificate.caCertSha256,
  };
}

/**
 * Installed only after the clean target APK exists: everything built from here on is a
 * non-deliverable test variant, and the target/delivery scans below prove it stayed clean.
 */
function installLocalHttpsTrust() {
  if (!localHttpsCertificate) {
    throw new Error("the local HTTPS certificate must exist before the debug trust is installed");
  }
  // Idempotent: the build path installs it right after the clean target exists, and a
  // `--no-build` run installs it just before the trusted delivery rebuild.
  if (localHttpsTrustInstalled) return;
  installDebugTrust({
    androidAppDir: ANDROID_APP,
    caPem: localHttpsCertificate.caPem,
    host: LOCAL_HTTPS_HOST,
  });
  const trust = debugTrustFilesAreDebugOnly(ANDROID_APP);
  record({
    title: "temporary test CA trust exists only in the debug source set",
    expected: "src/debug manifest + network config + CA raw resource; src/main manifest unchanged; no release source set",
    actual: JSON.stringify(trust),
    pass:
      trust.debugManifestReferencesConfig === true &&
      trust.debugConfigTrustsCa === true &&
      trust.mainManifestHasNetworkSecurityConfig === false &&
      trust.releaseSourceSetExists === false,
  });
  localHttpsTrustInstalled = true;
}

/**
 * Literals that must (or must not) appear in a build. The PEM body line is the real proof that
 * a build carries the throw-away CA; a resource name alone could be present for unrelated
 * reasons. `github.com` is the scanner's positive control on a real APK.
 */
function buildScanNeedles() {
  const needles = [
    { label: "source-host", value: source.host },
    { label: "production-feed-host", value: "github.com" },
  ];
  if (source.mode !== "local-https") return needles;
  const pemLine = String(localHttpsCertificate?.caPem ?? "")
    .split(/\r?\n/)
    .find((line) => /^[A-Za-z0-9+/=]{40,}$/.test(line));
  if (!pemLine) throw new Error("the test CA PEM body is unavailable for the APK scan");
  return needles.concat([
    { label: "unlisted-host", value: LOCAL_HTTPS_UNLISTED_HOST },
    { label: "test-ca-resource", value: "pideck_local_https_ca" },
    { label: "test-ca-pem-body", value: pemLine },
  ]);
}

function scanBuild(label, path, needles) {
  const scan = scanApkForNeedles(path, needles);
  artifacts.buildScans.push({ label, path: relative(REPO, path), ...scanEvidence(scan) });
  notes.push(`APK scan ${label}: ${JSON.stringify(scanEvidence(scan))}`);
  return scan;
}

function assertPristineSourceTree() {
  if (existsSync(ANDROID_DEBUG_SOURCE)) {
    throw new Error(
      `refusing to overwrite an existing debug source set: ${ANDROID_DEBUG_SOURCE}`,
    );
  }
}

function httpsLoopbackProbe({ servername = LOCAL_HTTPS_HOST } = {}) {
  return new Promise((resolveProbe) => {
    const request = httpsRequest(
      {
        host: "127.0.0.1",
        port: LOCAL_HTTPS_PORT,
        // 10.0.2.2 only exists inside an AVD, so the host-side probe dials loopback but
        // presents the AVD-facing name for SNI and certificate identity.
        servername,
        ca: localHttpsCertificate.caPem,
        path: HEALTH_PATH,
        method: "GET",
        rejectUnauthorized: true,
        headers: { host: servername, connection: "close" },
        timeout: 10000,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          const socket = res.socket;
          resolveProbe({
            status: res.statusCode,
            body: body.trim(),
            authorized: socket?.authorized ?? null,
            protocol: socket?.getProtocol?.() ?? null,
            subjectAltName: socket?.getPeerCertificate?.()?.subjectaltname ?? null,
          });
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error("loopback TLS probe timed out")));
    request.on("error", (error) => resolveProbe({ error: `${error?.code ?? ""} ${error?.message ?? error}`.trim() }));
    request.end();
  });
}

async function pingHostFromDevice(host) {
  const result = adb(["shell", "ping", "-c", "1", "-W", "3", host], {
    allowFailure: true,
    timeoutMs: 20000,
  });
  const text = `${result.stdout}${result.stderr}`.trim();
  notes.push(`device ping ${host}: ${text.split("\n")[0] ?? ""}`);
  return text.slice(0, 400) || "no output";
}

async function startTunnel(port) {
  if (!existsSync(CLOUDFLARED)) throw new Error(`cloudflared missing: ${CLOUDFLARED}`);
  ensureDir(dirs.tmp);
  // Account-less quick tunnels are rate limited (HTTP 429) when several are requested in a
  // short window. Retry with a pause instead of failing the whole (expensive) run.
  const maxAttempts = 4;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await openQuickTunnel(port, attempt);
    } catch (error) {
      lastError = error;
      log(`quick tunnel attempt ${attempt}/${maxAttempts} failed: ${error.message}`);
      await stopTunnel();
      if (attempt < maxAttempts) {
        log("waiting 90s before retrying the quick tunnel");
        await sleep(90000);
      }
    }
  }
  throw lastError;
}

async function openQuickTunnel(port, attempt) {
  const tag = `attempt-${attempt}`;
  const configPath = join(dirs.tmp, `cloudflared-empty-${tag}.yml`);
  const logPath = join(dirs.logs, `cloudflared-${tag}.log`);
  const pidPath = join(dirs.tmp, `cloudflared-${tag}.pid`);
  writeFileSync(configPath, "no-autoupdate: true\n");
  // cloudflared appends to --logfile; a stale URL from an earlier run must not be mistaken
  // for this attempt's quick tunnel.
  writeFileSync(logPath, "");
  const child = spawn(CLOUDFLARED, [
    "tunnel",
    "--url", `http://127.0.0.1:${port}`,
    "--no-autoupdate",
    "--config", configPath,
    "--logfile", logPath,
    "--pidfile", pidPath,
  ], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  tunnel = child;
  let output = "";
  let url = null;
  let exitCode = null;
  const deadline = Date.now() + 90000;
  const scan = () => {
    const match = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/.exec(output);
    if (match && !url) url = match[0];
  };
  child.stdout.on("data", (chunk) => {
    output += chunk.toString();
    scan();
  });
  child.stderr.on("data", (chunk) => {
    output += chunk.toString();
    scan();
  });
  child.on("exit", (code) => {
    exitCode = code;
    if (!url) log(`cloudflared exited early (${code}); see ${logPath}`);
  });
  while (!url && Date.now() < deadline) {
    if (existsSync(logPath)) {
      output += readFileSync(logPath, "utf8");
      scan();
    }
    if (!url && exitCode !== null) break;
    if (!url) await sleep(500);
  }
  if (!url) {
    throw new Error(
      `cloudflared did not report a quick-tunnel URL (exit ${exitCode}): ` +
        `${output.trim().split("\n").slice(-4).join(" | ")}; see ${logPath}`,
    );
  }
  log(`tunnel: ${url} (pid ${child.pid})`);
  // Wait until the public hostname answers through the tunnel.
  const healthUrl = `${url}/health.txt`;
  const healthDeadline = Date.now() + 180000;
  let lastError = null;
  let attempts = 0;
  while (Date.now() < healthDeadline) {
    attempts += 1;
    try {
      const response = await fetch(healthUrl, { cache: "no-store" });
      if (response.ok && (await response.text()).includes("ok")) {
        log(`tunnel health: ${healthUrl} -> ${response.status} (attempt ${attempts})`);
        artifacts.tunnel = { url, pid: child.pid, healthUrl, logPath, configPath, attempt };
        return url;
      }
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    if (attempts % 20 === 1) {
      log(`tunnel health attempt ${attempts}: ${lastError?.message ?? lastError}`);
    }
    if (exitCode !== null) break;
    await sleep(1500);
  }
  throw new Error(`tunnel did not become healthy: ${lastError?.message ?? "timeout"}; ${logPath}`);
}

async function stopTunnel() {
  if (!tunnel) return;
  const pid = tunnel.pid;
  const child = tunnel;
  tunnel = null;
  if (opts.keepTunnel) {
    log(`keeping tunnel pid ${pid} by request`);
    return;
  }
  if (!child.killed) child.kill("SIGTERM");
  await sleep(1500);
  if (child.exitCode === null && process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  }
  log(`stopped tunnel pid ${pid}`);
}

async function stopLocalHttps() {
  if (!localHttps) return;
  const closed = localHttps;
  localHttps = null;
  await closed.close();
  log(`closed local HTTPS listener ${closed.bound.address}:${closed.bound.port}`);
}

// --------------------------------------------------------------------------- device

function assertEmulator() {
  const qemu = adb(["shell", "getprop", "ro.kernel.qemu"]).stdout.trim();
  const model = adb(["shell", "getprop", "ro.product.model"]).stdout.trim();
  if (qemu !== "1" && !opts.allowPhysical) {
    throw new Error(
      `${serial} is not an emulator (ro.kernel.qemu=${qemu || "unset"}, model=${model}). ` +
        "Refusing to touch a physical phone; pass --allow-physical only if you mean it.",
    );
  }
}

function installedSummary() {
  const dump = adb(["shell", "dumpsys", "package", PACKAGE], { allowFailure: true }).stdout;
  const code = /versionCode=(\d+)/.exec(dump);
  const name = /versionName=([^\s]+)/.exec(dump);
  const update = /lastUpdateTime=([^\n]+)/.exec(dump);
  return {
    versionCode: code ? Number(code[1]) : null,
    versionName: name ? name[1].replace(/'/g, "") : null,
    lastUpdateTime: update ? update[1].trim() : null,
  };
}

function installApk(path) {
  const result = adb(["install", "-r", path], { timeoutMs: 300000, allowFailure: true });
  const text = `${result.stdout}\n${result.stderr}`;
  if (result.status !== 0 || !/Success/.test(text)) {
    throw new Error(`adb install failed for ${path}: ${text.trim()}`);
  }
}

function foregroundActivity() {
  const dump = adb(["shell", "dumpsys", "activity", "activities"], { allowFailure: true }).stdout;
  const match = /mResumedActivity[^\n]*?\s([a-zA-Z0-9._]+)\/([a-zA-Z0-9._$]+)/.exec(dump)
    ?? /topResumedActivity[^\n]*?\s([a-zA-Z0-9._]+)\/([a-zA-Z0-9._$]+)/.exec(dump);
  return match ? { packageName: match[1], activity: match[2] } : null;
}

function decodeXml(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function attribute(tag, name) {
  const match = new RegExp(`${name}="([^"]*)"`).exec(tag);
  return match ? decodeXml(match[1]) : "";
}

function uiNodes() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const dump = adb(["shell", "uiautomator", "dump", "/sdcard/pideck-ui.xml"], {
      allowFailure: true,
      timeoutMs: 30000,
    });
    if (dump.status === 0) {
      const xml = adb(["shell", "cat", "/sdcard/pideck-ui.xml"], { allowFailure: true }).stdout;
      if (xml.includes("<hierarchy")) {
        const nodes = [];
        for (const match of xml.matchAll(/<node\b[^>]*>/g)) {
          const tag = match[0];
          const bounds = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attribute(tag, "bounds"));
          if (!bounds) continue;
          nodes.push({
            text: attribute(tag, "text"),
            description: attribute(tag, "content-desc"),
            className: attribute(tag, "class"),
            clickable: attribute(tag, "clickable") === "true",
            checkable: attribute(tag, "checkable") === "true",
            checked: attribute(tag, "checked") === "true",
            enabled: attribute(tag, "enabled") !== "false",
            bounds: {
              x1: Number(bounds[1]),
              y1: Number(bounds[2]),
              x2: Number(bounds[3]),
              y2: Number(bounds[4]),
            },
          });
        }
        return nodes;
      }
    }
    spawnSync(adbPath, ["-s", serial, "shell", "input", "keyevent", "KEYCODE_WAKEUP"]);
    sleepSync(500);
  }
  return [];
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function tap(text) {
  const nodes = uiNodes().filter((node) => node.enabled && text.test(node.text));
  if (!nodes.length) return false;
  const node = nodes[0];
  const x = Math.round((node.bounds.x1 + node.bounds.x2) / 2);
  const y = Math.round((node.bounds.y1 + node.bounds.y2) / 2);
  adb(["shell", "input", "tap", String(x), String(y)]);
  log(`tapped "${node.text}" at ${x},${y}`);
  return true;
}

function tapNode(node) {
  const x = Math.round((node.bounds.x1 + node.bounds.x2) / 2);
  const y = Math.round((node.bounds.y1 + node.bounds.y2) / 2);
  adb(["shell", "input", "tap", String(x), String(y)]);
  log(`tapped "${node.text || node.className}" at ${x},${y}`);
  return { x, y };
}

/** Toggle the real "Allow from this source" switch on the Android settings screen. */
async function grantInstallPermissionInSettings() {
  const attempts = [];
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const nodes = uiNodes().filter((node) => node.enabled);
    const switchNode = nodes.find(
      (node) => node.checkable || /Switch/i.test(node.className),
    );
    if (switchNode) {
      if (switchNode.checked) return { tapped: "switch-already-on", attempts };
      const point = tapNode(switchNode);
      attempts.push({ via: "switch", className: switchNode.className, point });
    } else {
      const label = nodes.find((node) =>
        /^(Allow from this source|允许来自此来源|允許來自此來源)$/i.test(node.text),
      );
      if (!label) {
        await sleep(1000);
        continue;
      }
      const point = tapNode(label);
      attempts.push({ via: "label", text: label.text, point });
    }
    await sleep(1200);
    const appops = adb(["shell", "appops", "get", PACKAGE, "REQUEST_INSTALL_PACKAGES"], {
      allowFailure: true,
    }).stdout;
    if (/REQUEST_INSTALL_PACKAGES:\s*allow/i.test(appops)) {
      return { tapped: attempts.at(-1)?.via ?? "unknown", attempts };
    }
  }
  return { tapped: null, attempts };
}

async function confirmSystemInstall() {
  const deadline = Date.now() + 240000;
  const confirmationCopy = /^(Update|Install|Install anyway|INSTALL|UPDATE|Install app)$/i;
  let taps = 0;
  let swipes = 0;
  let lastForeground = null;
  while (Date.now() < deadline) {
    const installed = installedSummary();
    if (installed.versionCode === TARGET.versionCode) {
      return { installed: true, taps, summary: installed };
    }
    const foreground = foregroundActivity();
    lastForeground = foreground;
    if (foreground && /packageinstaller|permissioncontroller|com\.android\.settings/i.test(foreground.packageName)) {
      if (tap(confirmationCopy)) {
        taps += 1;
        await sleep(2500);
        continue;
      }
      if (swipes < 3) {
        adb(["shell", "input", "swipe", "540", "1500", "540", "900", "300"]);
        swipes += 1;
        await sleep(1000);
        continue;
      }
    }
    await sleep(1500);
  }
  return { installed: false, taps, lastForeground };
}

async function launchApp() {
  adb(["shell", "am", "force-stop", PACKAGE], { allowFailure: true });
  await sleep(800);
  adb([
    "shell", "am", "start", "-W", "-n", `${PACKAGE}/.MainActivity`,
  ], { allowFailure: true, timeoutMs: 30000 });
  await sleep(1500);
}

async function waitForWebView(timeoutMs = 90000) {
  const { _android } = await import("playwright");
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (!device) {
        const devices = await _android.devices();
        device = devices.find((candidate) => candidate.serial() === serial) ?? null;
      }
      if (device) {
        const views = await device.webViews();
        for (const view of views) {
          if (view.pkg() !== PACKAGE) continue;
          const candidate = await view.page();
          const hasPlugin = await candidate
            .evaluate(() => Boolean(window.Capacitor?.Plugins?.AppUpdater))
            .catch(() => false);
          if (hasPlugin) {
            page = candidate;
            return page;
          }
        }
        lastError = new Error("no PiDeck WebView with AppUpdater yet");
      } else {
        lastError = new Error(`device ${serial} not visible to playwright`);
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(1500);
  }
  throw new Error(`WebView not available: ${lastError?.message ?? "timeout"}`);
}

async function reconnect() {
  await launchApp();
  return waitForWebView();
}

async function pluginCall(params, { timeoutMs = 300000, listenProgress = true } = {}) {
  const promise = page.evaluate(
    async ({ params: callParams, listenProgress: wantProgress }) => {
      const plugin = window.Capacitor?.Plugins?.AppUpdater;
      if (!plugin) return { ok: false, code: "plugin-missing", message: "AppUpdater plugin unavailable" };
      const progress = [];
      let handle = null;
      if (wantProgress) {
        try {
          handle = await plugin.addListener("downloadProgress", (payload) => {
            progress.push({ received: payload?.received ?? null, total: payload?.total ?? null });
          });
        } catch {
          handle = null;
        }
      }
      try {
        const result = await plugin.downloadAndInstall(callParams);
        return { ok: true, status: result?.status ?? null, progress };
      } catch (error) {
        return {
          ok: false,
          code: error?.code ?? null,
          message: String(error?.message ?? error),
          progress,
        };
      } finally {
        try {
          await handle?.remove();
        } catch {
          /* listener teardown is best effort */
        }
      }
    },
    { params, listenProgress },
  );
  const result = await Promise.race([
    promise,
    sleep(timeoutMs).then(() => ({ timedOut: true })),
  ]);
  if (result?.timedOut) return { ok: false, code: "timeout", message: `plugin call exceeded ${timeoutMs}ms`, progress: [] };
  return result;
}

async function openUpdatesPanel() {
  const buttons = page.locator("[data-open-updates]");
  const count = await buttons.count();
  for (let index = 0; index < count; index += 1) {
    const button = buttons.nth(index);
    if (!(await button.isVisible())) continue;
    await button.scrollIntoViewIfNeeded().catch(() => undefined);
    await button.click();
    const dialog = page.locator("dialog[data-update-panel]");
    await dialog.waitFor({ state: "visible", timeout: 15000 });
    return dialog;
  }
  throw new Error("[data-open-updates] is not visible");
}

async function textOf(locator) {
  return (await locator.first().textContent()) ?? "";
}

async function waitForText(locator, pattern, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    last = await textOf(locator);
    if (pattern.test(last)) return last;
    await sleep(400);
  }
  throw new Error(`text ${pattern} not seen; last="${last}"`);
}

// --------------------------------------------------------------------------- default feed probe

async function probeDefaultFeed() {
  const attempts = [];
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const started = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      const response = await fetch(DEFAULT_FEED, { signal: controller.signal, cache: "no-store" });
      clearTimeout(timer);
      attempts.push({ attempt, status: response.status, ms: Date.now() - started });
      if (response.status) break;
    } catch (error) {
      attempts.push({ attempt, error: String(error?.message ?? error), ms: Date.now() - started });
    }
  }
  artifacts.defaultFeed = { url: DEFAULT_FEED, attempts };
  notes.push(`default public feed probe: ${JSON.stringify(artifacts.defaultFeed.attempts)}`);
}

// --------------------------------------------------------------------------- test data

function prepareServerContent({ target, delivery, wrongSigner }) {
  ensureDir(join(serverRoot, "app"));
  const corrupt = join(serverRoot, "app", "target-corrupt.apk");
  copyFileSync(target.path, corrupt);
  const corruptBytes = readFileSync(corrupt);
  corruptBytes[4096] ^= 0xff;
  writeFileSync(corrupt, corruptBytes);

  const truncated = join(serverRoot, "app", "target-truncated.apk");
  const truncatedBytes = readFileSync(target.path).subarray(0, target.size - 9828);
  writeFileSync(truncated, truncatedBytes);

  copyFileSync(target.path, join(serverRoot, "app", "target.apk"));
  copyFileSync(delivery.path, join(serverRoot, "app", "old.apk"));
  copyFileSync(wrongSigner.path, join(serverRoot, "app", "wrong-signer.apk"));

  writeFileSync(join(serverRoot, HEALTH_PATH.slice(1)), HEALTH_BODY);
  return {
    corrupt,
    truncated,
    old: join(serverRoot, "app", "old.apk"),
    wrongSigner: join(serverRoot, "app", "wrong-signer.apk"),
    targetCopy: join(serverRoot, "app", "target.apk"),
  };
}

function writeManifest({ url, sha256, size }) {
  const manifest = {
    schema: 1,
    appId: PACKAGE,
    android: {
      versionName: TARGET.versionName,
      versionCode: TARGET.versionCode,
      url,
      sha256,
      size,
      notes: {
        "en-US": "Acceptance build produced from the current worktree.",
        "zh-CN": "由当前工作区构建的验收包。",
      },
    },
  };
  const file = join(serverRoot, "pideck-mobile-update.json");
  writeFileSync(file, JSON.stringify(manifest, null, 2));
  return file;
}

// --------------------------------------------------------------------------- main

async function main() {
  // Record what this run creates before creating anything: cleanup must never remove a
  // directory, or the backup root, that already belonged to the user or another agent.
  ownedDirs = [dirs.evidence, dirs.logs, dirs.apks, dirs.server, dirs.tmp].filter(
    (dir) => !existsSync(dir),
  );
  for (const dir of [dirs.evidence, dirs.logs, dirs.apks, dirs.tmp, dirs.server]) ensureDir(dir);
  serverRoot = dirs.server;
  backupRootExisted = existsSync(join(workspace, "backup"));

  notes.push(`repo ${REPO}`);
  notes.push(`serial ${serial}`);
  notes.push(`workspace ${workspace}`);
  notes.push(`project version ${projectVersions.versionName} (${projectVersions.versionCode})`);
  notes.push(
    `temporary test versions: baseline ${BASELINE.versionName} (${BASELINE.versionCode}), ` +
      `target ${TARGET.versionName} (${TARGET.versionCode}); neither is a production release`,
  );
  notes.push(
    `delivery ${DELIVERY_APK}` +
      (deliveryPlan.overridden ? ` (explicit override; auto path ${deliveryPlan.auto})` : " (auto-matched to project)"),
  );

  if (!existsSync(adbPath)) throw new Error(`adb missing: ${adbPath}`);

  // Back up every project file this run rewrites (build.gradle, web assets, dist, the existing
  // debug APK, and the debug-only TLS trust) before touching anything. git restore is
  // deliberately not used: the worktree carries the user's own uncommitted edits.
  snapshot = new PathSnapshot(join(workspace, "backup"))
    .add("build.gradle", GRADLE_FILE)
    .add("android-assets", ASSETS)
    .add("dist", DIST)
    .add("app-debug.apk", DEBUG_APK)
    .add("android-debug-source", ANDROID_DEBUG_SOURCE)
    .capture();
  notes.push(
    `pre-run snapshot: ${snapshot.entries
      .map((entry) => `${entry.key}=${entry.kind}${entry.sha256 ? `:${entry.sha256}` : ""}`)
      .join(", ")}`,
  );

  if (!existsSync(DELIVERY_APK)) throw new Error(`delivery APK missing: ${DELIVERY_APK}`);
  delivery = apkInfo(DELIVERY_APK);
  const deliveryProblems = deliveryMismatch({
    apk: delivery,
    project: projectVersions,
    packageName: PACKAGE,
  });
  if (deliveryProblems.length) {
    throw new Error(`delivery APK does not match the current project: ${deliveryProblems.join("; ")}`);
  }
  record({
    title: deliveryPlan.overridden
      ? "explicit delivery override is inspected and recorded, not assumed"
      : "delivery APK auto-matches the current project version",
    expected: `${PACKAGE} ${projectVersions.versionName} (${projectVersions.versionCode}) + sha256`,
    actual: JSON.stringify(delivery),
    pass:
      deliveryProblems.length === 0 &&
      /^[0-9a-f]{64}$/.test(delivery.sha256) &&
      Boolean(delivery.signerSha256),
  });
  if (deliveryPlan.overridden) {
    notes.push(`delivery override sha256=${delivery.sha256} signer=${delivery.signerSha256}`);
  }
  if (existsSync(DEBUG_APK)) {
    const debugBuild = apkInfo(DEBUG_APK);
    record({
      title: "delivery APK is byte-identical to the project's existing debug build output",
      expected: debugBuild.sha256,
      actual: delivery.sha256,
      pass: debugBuild.sha256 === delivery.sha256,
    });
  }

  assertEmulator();
  deviceReady = true;
  adb(["shell", "input", "keyevent", "KEYCODE_WAKEUP"], { allowFailure: true });
  adb(["shell", "wm", "dismiss-keyguard"], { allowFailure: true });
  const before = installedSummary();
  notes.push(`installed before: ${JSON.stringify(before)}`);

  // Only the disposable isolated emulator is mutated. A fresh install makes the first-run
  // unknown-source permission state real; the grant itself later happens in Android settings.
  adb(["uninstall", PACKAGE], { allowFailure: true, timeoutMs: 120000 });
  installApk(delivery.path);
  const installedDelivery = installedSummary();
  record({
    title: "delivery build installed as a fresh install on the isolated emulator",
    expected: `${delivery.versionName} (${delivery.versionCode})`,
    actual: JSON.stringify(installedDelivery),
    pass:
      installedDelivery.versionCode === delivery.versionCode &&
      installedDelivery.versionName === delivery.versionName,
  });
  const appopsBefore = adb(["shell", "appops", "get", PACKAGE, "REQUEST_INSTALL_PACKAGES"], {
    allowFailure: true,
  }).stdout.trim();
  notes.push(`install permission before any grant: ${appopsBefore}`);
  record({
    title: "fresh install starts without the unknown-source install permission",
    expected: "REQUEST_INSTALL_PACKAGES not allowed",
    actual: appopsBefore,
    pass: !/REQUEST_INSTALL_PACKAGES:\s*allow/i.test(appopsBefore),
  });

  await probeDefaultFeed();

  // Device-side DNS checks before any build: if the AVD cannot resolve the sslip.io names to
  // its own 10.0.2.2 alias, no certificate or trust anchor can save the run. The unlisted name
  // must resolve to the same alias, which is what makes the adversarial redirect local-only.
  const devicePing = await pingHostFromDevice(LOCAL_HTTPS_HOST);
  record({
    title: `emulator resolves ${LOCAL_HTTPS_HOST} to the host alias 10.0.2.2`,
    expected: `ping resolves ${LOCAL_HTTPS_HOST} -> 10.0.2.2`,
    actual: devicePing,
    pass: /(^|[^0-9.])10\.0\.2\.2([^0-9]|$)/.test(devicePing),
  });
  const unlistedPing = await pingHostFromDevice(LOCAL_HTTPS_UNLISTED_HOST);
  record({
    title: `emulator also resolves the adversarial ${LOCAL_HTTPS_UNLISTED_HOST} to 10.0.2.2, so the redirect never leaves the host`,
    expected: `ping resolves ${LOCAL_HTTPS_UNLISTED_HOST} -> 10.0.2.2`,
    actual: unlistedPing,
    pass: /(^|[^0-9.])10\.0\.2\.2([^0-9]|$)/.test(unlistedPing),
  });

  await startServer();
  if (opts.tunnelUrl) {
    const healthUrl = `${opts.tunnelUrl}${HEALTH_PATH}`;
    const response = await fetch(healthUrl, { cache: "no-store" });
    const body = (await response.text()).trim();
    if (!response.ok || body !== "ok") {
      throw new Error(`--tunnel-url health check failed: ${healthUrl} -> ${response.status} ${body}`);
    }
    artifacts.tunnel = { url: opts.tunnelUrl, reused: true, healthUrl };
    source = { mode: "reused-tunnel", url: opts.tunnelUrl, host: new URL(opts.tunnelUrl).hostname };
    log(`reusing tunnel ${opts.tunnelUrl}`);
  } else if (opts.quickTunnel) {
    await startTunnel(adbHttpPort);
    source = {
      mode: "quick-tunnel",
      url: artifacts.tunnel.url,
      host: new URL(artifacts.tunnel.url).hostname,
    };
  } else {
    source = await startLocalHttpsSource();
  }
  notes.push(`update source: ${JSON.stringify(source)}`);
  const redirectFixtures = configureRedirectFixtures();
  notes.push(
    `redirect fixture paths: ${(redirectFixtures ?? []).map((entry) => entry.path).join(", ") || "(none)"}`,
  );

  // Inspect the delivered APK before any build could replace it: it must be free of the
  // temporary CA and host even though this run can verify the local certificate. The
  // `github.com` needle proves the scanner actually finds a real host string in a real APK.
  const apkNeedles = buildScanNeedles();
  const deliveryScan = scanBuild("delivery", DELIVERY_APK, apkNeedles);
  record({
    title: "delivered APK carries neither the temporary test CA nor any local test host",
    expected:
      "entries > 0, production-feed-host present, no source-host/unlisted-host/test-ca-* label, no skipped members",
    actual: JSON.stringify(scanEvidence(deliveryScan)),
    pass:
      deliveryScan.entries > 0 &&
      deliveryScan.skipped.length === 0 &&
      labelsOf(deliveryScan).includes("production-feed-host") &&
      deliveryScan.hits.every((hit) => hit.label === "production-feed-host"),
  });

  const targetApkPath = opts.targetApk ?? join(dirs.apks, `PiDeck-Mobile-${TARGET.versionName}-debug.apk`);
  const baselineApkPath = opts.baselineApk ?? join(dirs.apks, `PiDeck-Mobile-${BASELINE.versionName}-testfeed.apk`);

  if (opts.noBuild) {
    for (const [label, path] of [["target", targetApkPath], ["baseline", baselineApkPath]]) {
      if (!existsSync(path)) throw new Error(`--no-build ${label} APK missing: ${path}`);
    }
    if (source.mode === "local-https") {
      notes.push(
        "--no-build: supplied APKs are used as-is; the local trust is injected into the source tree only for the trusted-delivery rebuild",
      );
    }
  } else {
    // The clean target must be built while the source tree carries no test CA trust, so its
    // APK can be proved free of the temporary host and CA. Only afterwards may the debug trust
    // be installed for the disposable baseline and trusted-delivery variants.
    if (source.mode === "local-https") {
      assertPristineSourceTree();
      record({
        title: "clean target APK is built before any temporary test CA trust is installed",
        expected: `no ${relative(REPO, ANDROID_DEBUG_SOURCE)} when the target build starts`,
        actual: `${relative(REPO, ANDROID_DEBUG_SOURCE)} ${existsSync(ANDROID_DEBUG_SOURCE) ? "present" : "absent"}`,
        pass: !existsSync(ANDROID_DEBUG_SOURCE),
      });
    }
    log("building target APK (clean web bundle, no local trust)");
    buildWeb({});
    capCopy();
    buildApk({
      versionCode: TARGET.versionCode,
      versionName: TARGET.versionName,
      output: targetApkPath,
      logName: "build-target.log",
    });
    if (source.mode === "local-https") installLocalHttpsTrust();
    log("building baseline APK (test feed baked into the web bundle)");
    const feedUrl =
      opts.feedUrl ?? `${source.url}/pideck-mobile-update.json`;
    const host = new URL(feedUrl).hostname;
    buildWeb({ feedUrl, hosts: [host] });
    capCopy();
    buildApk({
      versionCode: BASELINE.versionCode,
      versionName: BASELINE.versionName,
      output: baselineApkPath,
      logName: "build-baseline.log",
      updateHosts: [host],
    });
    writeFileSync(join(dirs.evidence, "feed-url.txt"), `${feedUrl}\n`);
    artifacts.feed = { url: feedUrl, host };
  }

  const target = apkInfo(targetApkPath);
  const baseline = apkInfo(baselineApkPath);
  if (target.versionCode !== TARGET.versionCode || target.versionName !== TARGET.versionName) {
    throw new Error(`target APK is ${target.versionName} (${target.versionCode})`);
  }
  if (baseline.versionCode !== BASELINE.versionCode || baseline.versionName !== BASELINE.versionName) {
    throw new Error(`baseline APK is ${baseline.versionName} (${baseline.versionCode})`);
  }
  if (
    baseline.signerSha256 &&
    delivery.signerSha256 &&
    baseline.signerSha256 !== delivery.signerSha256
  ) {
    throw new Error(
      `baseline APK signer ${baseline.signerSha256} != delivery ${delivery.signerSha256}; ` +
        "the debug keystore changed and an in-place upgrade would be refused",
    );
  }
  if (target.signerSha256 && baseline.signerSha256 && target.signerSha256 !== baseline.signerSha256) {
    throw new Error(
      `target APK signer ${target.signerSha256} != baseline ${baseline.signerSha256}; ` +
        "the in-place upgrade from the baseline would be refused",
    );
  }

  // Prove by inspection, not by construction: the clean target and the delivered APK must not
  // contain the throw-away CA or a local host, while the disposable baseline must (positive
  // control that the scanner really reads the places a build would hide them).
  const targetScan = scanBuild("target", targetApkPath, apkNeedles);
  record({
    title: "clean target APK carries neither the test CA nor any local test host",
    expected:
      "production-feed-host present; source-host/unlisted-host/test-ca-* absent; every member scanned",
    actual: JSON.stringify(scanEvidence(targetScan)),
    pass:
      targetScan.entries > 0 &&
      targetScan.skipped.length === 0 &&
      labelsOf(targetScan).includes("production-feed-host") &&
      targetScan.hits.every((hit) => hit.label === "production-feed-host"),
  });
  if (source.mode === "local-https") {
    const baselineScan = scanBuild("baseline", baselineApkPath, apkNeedles);
    record({
      title: "test-feed baseline is the intended positive control: it carries the test CA and the source host",
      expected: "labels include test-ca-resource + test-ca-pem-body + source-host; unlisted-host absent",
      actual: JSON.stringify(scanEvidence(baselineScan)),
      pass:
        labelsOf(baselineScan).includes("test-ca-resource") &&
        labelsOf(baselineScan).includes("test-ca-pem-body") &&
        labelsOf(baselineScan).includes("source-host") &&
        !labelsOf(baselineScan).includes("unlisted-host") &&
        baselineScan.skipped.length === 0,
    });
  }
  artifacts.builds.push({ ...target, role: "target" }, { ...baseline, role: "baseline" });

  // The delivered build predates the temporary debug trust, so it cannot validate the local
  // CA. Rebuild the same project version from this source with the trust compiled in and install
  // that instead; the delivered APK file is never modified.
  let trustedDelivery = null;
  if (source.mode === "local-https") {
    installLocalHttpsTrust();
    log("building the trusted delivery rebuild (local HTTPS run only)");
    const path = join(dirs.apks, `PiDeck-Mobile-${projectVersions.versionName}-localhttps-debug.apk`);
    trustedDelivery = buildApk({
      versionCode: projectVersions.versionCode,
      versionName: projectVersions.versionName,
      output: path,
      logName: "build-trusted-delivery.log",
      updateHosts: [source.host],
    });
    const trustedScan = scanBuild("trusted-delivery", path, apkNeedles);
    record({
      title: "trusted delivery rebuild carries the CA and local host only because it is a temporary variant",
      expected: "test-ca-pem-body + source-host present; unlisted-host absent",
      actual: JSON.stringify(scanEvidence(trustedScan)),
      pass:
        labelsOf(trustedScan).includes("test-ca-pem-body") &&
        labelsOf(trustedScan).includes("source-host") &&
        !labelsOf(trustedScan).includes("unlisted-host"),
    });
    artifacts.builds.push({ ...trustedDelivery, role: "trusted-delivery-rebuild" });
    record({
      title: `temporary ${projectVersions.versionName} rebuild carries the test CA trust and the delivery signer`,
      expected: `${projectVersions.versionName} (${projectVersions.versionCode}) signed by ${delivery.signerSha256}`,
      actual: JSON.stringify({ versionCode: trustedDelivery.versionCode, signer: trustedDelivery.signerSha256 }),
      pass:
        trustedDelivery.versionCode === delivery.versionCode &&
        trustedDelivery.signerSha256 === delivery.signerSha256,
    });
  }

  const wrongSigner = resignApk(
    target.path,
    join(dirs.tmp, "target-wrong-signer.apk"),
    join(dirs.tmp, "other-signer.keystore"),
  );

  const content = prepareServerContent({ target, delivery, wrongSigner });
  const sourceUrl = source.url;
  const manifestPath = source.mode === "local-https" ? REDIRECT_RELATIVE_PATH : TARGET_PATH;
  const manifestUrl = `${sourceUrl}${manifestPath}`;
  const manifestFile = writeManifest({
    url: manifestUrl,
    sha256: target.sha256,
    size: target.size,
  });
  const manifestOnDisk = JSON.parse(readFileSync(manifestFile, "utf8"));
  record({
    title:
      source.mode === "local-https"
        ? "feed manifest advertises the relative-302 fixture, not the APK file directly"
        : `feed manifest advertises ${TARGET_PATH} directly`,
    expected: manifestUrl,
    actual: manifestOnDisk.android?.url ?? "(missing)",
    pass: manifestOnDisk.android?.url === manifestUrl,
  });
  artifacts.feed = {
    url: opts.feedUrl ?? `${sourceUrl}/pideck-mobile-update.json`,
    manifestFile,
    host: source.host,
  };

  // Record the test artifacts (hashes are evidence; the files themselves are deleted later).
  const fixture = {
    corrupt: fileDigest(content.corrupt),
    truncated: fileDigest(content.truncated),
    old: apkInfo(content.old),
    wrongSigner,
  };
  notes.push(`fixtures: ${JSON.stringify(fixture)}`);

  // ---- webview + plugin precondition
  if (trustedDelivery) {
    // In-place upgrade: same package and signer, so the first-run permission state survives.
    installApk(trustedDelivery.path);
    const installed = installedSummary();
    record({
      title: "the isolated emulator runs the trusted rebuild for the download matrix",
      expected: `${delivery.versionName} (${delivery.versionCode}) installed in place, permission still not granted`,
      actual: JSON.stringify(installed),
      pass:
        installed.versionCode === delivery.versionCode &&
        installed.versionName === delivery.versionName,
    });
  }
  await reconnect();

  const info = await page.evaluate(() => window.Capacitor.Plugins.AppUpdater.getInfo());
  record({
    title: "native AppUpdater bridge is present in the real WebView (first-run permission state)",
    expected: `${PACKAGE} ${delivery.versionName} (${delivery.versionCode}), installPackagesAllowed false`,
    actual: JSON.stringify(info),
    pass:
      info?.platform === "android" &&
      info?.appId === PACKAGE &&
      info?.versionCode === delivery.versionCode &&
      info?.installPackagesAllowed === false,
    evidence: [await pageShot("bridge-getinfo")],
  });

  // The permission gate runs before the network: this valid request must fail without a byte
  // of the target APK being served.
  const targetServedBefore = requests.filter(
    (request) => request.path === "/app/target.apk" && request.status === 200,
  ).length;
  const permissionAttempt = await pluginCall(
    {
      url: `${sourceUrl}/app/target.apk`,
      sha256: target.sha256,
      size: target.size,
      versionCode: TARGET.versionCode,
      versionName: TARGET.versionName,
    },
    { listenProgress: false },
  );
  const targetServedAfter = requests.filter(
    (request) => request.path === "/app/target.apk" && request.status === 200,
  ).length;
  record({
    title: "plugin refuses a valid download while unknown-source installs are not allowed",
    expected: "install-permission",
    actual: `${permissionAttempt.code ?? "(none)"} ${permissionAttempt.message ?? ""}`.trim(),
    pass: permissionAttempt.ok === false && permissionAttempt.code === "install-permission",
  });
  record({
    title: "permission rejection happened before any APK byte was transferred",
    expected: `${targetServedBefore} target responses`,
    actual: `${targetServedAfter} target responses`,
    pass: targetServedAfter === targetServedBefore,
  });
  record({
    title: "installed app is untouched after install-permission rejection",
    expected: `${delivery.versionName} (${delivery.versionCode})`,
    actual: JSON.stringify(installedSummary()),
    pass: installedSummary().versionCode === delivery.versionCode,
  });

  // Test setup for the download/verify matrix below. The genuine first-run grant through the
  // Android settings UI is exercised later, before the UI feed flow.
  adb(["shell", "appops", "set", PACKAGE, "REQUEST_INSTALL_PACKAGES", "allow"], {
    allowFailure: true,
  });
  const appopsAllowed = adb(["shell", "appops", "get", PACKAGE, "REQUEST_INSTALL_PACKAGES"], {
    allowFailure: true,
  }).stdout.trim();
  notes.push(`download-matrix setup appops: ${appopsAllowed}`);
  const infoAllowed = await page.evaluate(() => window.Capacitor.Plugins.AppUpdater.getInfo());
  record({
    title: "download-matrix setup: the plugin sees the temporary install grant",
    expected: "installPackagesAllowed true",
    actual: JSON.stringify({ appopsAllowed, infoAllowed }),
    pass: infoAllowed?.installPackagesAllowed === true,
  });

  // ---- direct plugin rejections
  const invalidSha = await pluginCall(
    { url: `${sourceUrl}/app/target.apk`, sha256: "abc", size: target.size, versionCode: TARGET.versionCode, versionName: TARGET.versionName },
    { listenProgress: false },
  );
  record({
    title: "plugin rejects a malformed SHA-256 parameter",
    expected: "download-checksum",
    actual: `${invalidSha.code ?? "(none)"} ${invalidSha.message ?? ""}`.trim(),
    pass: invalidSha.ok === false && invalidSha.code === "download-checksum",
  });

  const invalidSize = await pluginCall(
    { url: `${sourceUrl}/app/target.apk`, sha256: target.sha256, size: 0, versionCode: TARGET.versionCode, versionName: TARGET.versionName },
    { listenProgress: false },
  );
  record({
    title: "plugin rejects a zero package size",
    expected: "download-size",
    actual: `${invalidSize.code ?? "(none)"} ${invalidSize.message ?? ""}`.trim(),
    pass: invalidSize.ok === false && invalidSize.code === "download-size",
  });

  const httpAttempt = await pluginCall(
    {
      url: `http://127.0.0.1:${adbHttpPort}/app/target.apk`,
      sha256: target.sha256,
      size: target.size,
      versionCode: TARGET.versionCode,
      versionName: TARGET.versionName,
    },
    { listenProgress: false },
  );
  record({
    title: "plugin refuses a plain-HTTP download URL",
    expected: "download-failed (HTTPS only)",
    actual: `${httpAttempt.code ?? "(none)"} ${httpAttempt.message ?? ""}`.trim(),
    pass: httpAttempt.ok === false && httpAttempt.code === "download-failed" && /HTTPS/i.test(httpAttempt.message ?? ""),
  });

  const truncatedAttempt = await pluginCall(
    {
      url: `${sourceUrl}/app/target-truncated.apk`,
      sha256: target.sha256,
      size: target.size,
      versionCode: TARGET.versionCode,
      versionName: TARGET.versionName,
    },
    { listenProgress: false },
  );
  record({
    title: "plugin rejects a truncated download (server Content-Length mismatch)",
    expected: "download-size",
    actual: `${truncatedAttempt.code ?? "(none)"} ${truncatedAttempt.message ?? ""}`.trim(),
    pass: truncatedAttempt.ok === false && truncatedAttempt.code === "download-size",
  });
  record({
    title: "installed app is untouched after download-size rejection",
    expected: `${delivery.versionName} (${delivery.versionCode})`,
    actual: JSON.stringify(installedSummary()),
    pass: installedSummary().versionCode === delivery.versionCode,
  });

  const corruptAttempt = await pluginCall(
    {
      url: `${sourceUrl}/app/target-corrupt.apk`,
      sha256: target.sha256,
      size: target.size,
      versionCode: TARGET.versionCode,
      versionName: TARGET.versionName,
    },
    { listenProgress: true },
  );
  const corruptProgress = lastProgress(corruptAttempt.progress);
  record({
    title: "plugin rejects a corrupted download with the pinned SHA-256",
    expected: "download-checksum",
    actual: `${corruptAttempt.code ?? "(none)"} ${corruptAttempt.message ?? ""}`.trim(),
    pass: corruptAttempt.ok === false && corruptAttempt.code === "download-checksum",
  });
  record({
    title: "corrupted download really transferred every byte before hashing",
    expected: `last progress ${target.size}/${target.size}`,
    actual: JSON.stringify(corruptProgress),
    pass: corruptProgress?.received === target.size && corruptProgress?.total === target.size,
  });
  record({
    title: "installed app is untouched after checksum rejection",
    expected: `${delivery.versionName} (${delivery.versionCode})`,
    actual: JSON.stringify(installedSummary()),
    pass: installedSummary().versionCode === delivery.versionCode,
  });

  const wrongSignerAttempt = await pluginCall(
    {
      url: `${sourceUrl}/app/wrong-signer.apk`,
      sha256: fixture.wrongSigner.sha256,
      size: fixture.wrongSigner.size,
      versionCode: fixture.wrongSigner.versionCode,
      versionName: TARGET.versionName,
    },
    { listenProgress: true },
  );
  record({
    title: "plugin rejects an APK signed by a different certificate",
    expected: "signature-mismatch",
    actual: `${wrongSignerAttempt.code ?? "(none)"} ${wrongSignerAttempt.message ?? ""}`.trim(),
    pass: wrongSignerAttempt.ok === false && wrongSignerAttempt.code === "signature-mismatch",
  });
  record({
    title: "installed app is untouched after signature rejection",
    expected: `${delivery.versionName} (${delivery.versionCode})`,
    actual: JSON.stringify(installedSummary()),
    pass: installedSummary().versionCode === delivery.versionCode,
  });

  const notNewerAttempt = await pluginCall(
    {
      url: `${sourceUrl}/app/old.apk`,
      sha256: fixture.old.sha256,
      size: fixture.old.size,
      versionCode: fixture.old.versionCode,
      versionName: fixture.old.versionName,
    },
    { listenProgress: true },
  );
  record({
    title: "plugin refuses a package that is not newer than the installed build",
    expected: "version-not-newer",
    actual: `${notNewerAttempt.code ?? "(none)"} ${notNewerAttempt.message ?? ""}`.trim(),
    pass: notNewerAttempt.ok === false && notNewerAttempt.code === "version-not-newer",
  });

  const versionMismatchAttempt = await pluginCall(
    {
      url: `${sourceUrl}/app/old.apk`,
      sha256: fixture.old.sha256,
      size: fixture.old.size,
      versionCode: TARGET.versionCode,
      versionName: TARGET.versionName,
    },
    { listenProgress: true },
  );
  record({
    title: "plugin refuses a package whose versionCode differs from the pinned one",
    expected: "version-mismatch",
    actual: `${versionMismatchAttempt.code ?? "(none)"} ${versionMismatchAttempt.message ?? ""}`.trim(),
    pass: versionMismatchAttempt.ok === false && versionMismatchAttempt.code === "version-mismatch",
  });

  // ---- direct plugin happy path: download, verify, open the real system installer
  const installAttempt = await pluginCall({
    url: `${sourceUrl}/app/target.apk`,
    sha256: target.sha256,
    size: target.size,
    versionCode: TARGET.versionCode,
    versionName: TARGET.versionName,
  });
  const happyProgress = lastProgress(installAttempt.progress);
  record({
    title: `plugin downloads the valid ${TARGET.versionName} test APK over HTTPS, verifies it, and opens the system installer`,
    expected: 'status "installer-opened"',
    actual: JSON.stringify({ ok: installAttempt.ok, status: installAttempt.status, code: installAttempt.code, message: installAttempt.message }),
    pass: installAttempt.ok === true && installAttempt.status === "installer-opened",
  });
  record({
    title: "valid download reported cumulative byte progress equal to the pinned size",
    expected: `last progress ${target.size}/${target.size}`,
    actual: JSON.stringify(happyProgress),
    pass: happyProgress?.received === target.size && happyProgress?.total === target.size,
  });
  if (source.mode === "local-https") {
    // The fixture listens on 127.0.0.1 only, so bytes that reached the device came through
    // this run's TLS listener: a plain-HTTP retry could not have fetched them at all.
    const apkOverTls = httpsRequests.filter((entry) => entry.path === "/app/target.apk");
    record({
      title: "the downloaded APK reached the fixture through the local TLS listener",
      expected: `an https /app/target.apk request with status 200 and ${target.size} bytes`,
      actual: JSON.stringify(apkOverTls),
      pass: apkOverTls.some((entry) => entry.status === 200 && entry.bytes === target.size),
    });
  }
  await sleep(2500);
  const foreground = foregroundActivity();
  const installerShot = await shot("system-installer-direct", { adbShot: true });
  record({
    title: "Android package installer is actually in the foreground after the download",
    expected: "packageinstaller activity",
    actual: JSON.stringify(foreground),
    pass: Boolean(foreground && /packageinstaller/i.test(foreground.packageName)),
    evidence: [installerShot],
  });
  // Cancel this direct-plugin install so the UI flow starts from the baseline build.
  adb(["shell", "input", "keyevent", "4"]);
  await sleep(2500);
  record({
    title: "cancelling the system installer leaves the installed version unchanged",
    expected: `${delivery.versionName} (${delivery.versionCode})`,
    actual: JSON.stringify(installedSummary()),
    pass: installedSummary().versionCode === delivery.versionCode,
  });
  await reconnect();

  if (source.mode === "local-https") {
    // ---- redirect policy: a real 302 chain must be followed, and a hostile 302 must die in
    // the native policy before a socket is opened.
    const redirectUrl = `${sourceUrl}${REDIRECT_RELATIVE_PATH}`;
    const redirectMark = httpsRequests.length;
    const redirectAttempt = await pluginCall({
      url: redirectUrl,
      sha256: target.sha256,
      size: target.size,
      versionCode: TARGET.versionCode,
      versionName: TARGET.versionName,
    });
    const redirectWindow = await settledRequests(redirectMark);
    const redirectProgress = lastProgress(redirectAttempt.progress);
    const expectedRedirectLedger = [
      { path: REDIRECT_RELATIVE_PATH, status: 302, bytes: 0 },
      { path: TARGET_PATH, status: 200, bytes: target.size },
    ];
    record({
      title: `plugin follows the relative 302 to ${TARGET_PATH}, verifies the APK, and opens the system installer`,
      expected: `status "installer-opened" with progress ${target.size}/${target.size}`,
      actual: JSON.stringify({
        ok: redirectAttempt.ok,
        status: redirectAttempt.status,
        code: redirectAttempt.code,
        message: redirectAttempt.message,
        lastProgress: redirectProgress,
      }),
      pass:
        redirectAttempt.ok === true &&
        redirectAttempt.status === "installer-opened" &&
        redirectProgress?.received === target.size &&
        redirectProgress?.total === target.size,
    });
    record({
      title: "relative 302 cost exactly one redirect and one full target body",
      expected: JSON.stringify(expectedRedirectLedger),
      actual: JSON.stringify(requestLedger(redirectWindow)),
      pass:
        JSON.stringify(requestLedger(redirectWindow)) === JSON.stringify(expectedRedirectLedger) &&
        redirectWindow.every((entry) => hostOf(entry) === source.host),
    });
    await sleep(2500);
    const redirectForeground = foregroundActivity();
    record({
      title: "relative-302 download opened the real system installer",
      expected: "packageinstaller activity in the foreground",
      actual: JSON.stringify(redirectForeground),
      pass: /packageinstaller/i.test(redirectForeground?.packageName ?? ""),
      evidence: [await shot("system-installer-redirect", { adbShot: true })],
    });
    adb(["shell", "input", "keyevent", "4"]);
    await sleep(2500);
    record({
      title: "cancelling the redirect install leaves the installed delivery build unchanged",
      expected: `${delivery.versionName} (${delivery.versionCode})`,
      actual: JSON.stringify(installedSummary()),
      pass: installedSummary().versionCode === delivery.versionCode,
    });
    await reconnect();

    // Adversarial hop: a second name that resolves to the same host loopback and is absent from
    // both the certificate and the compiled-in allow-list.
    const unlistedUrl = `${sourceUrl}${REDIRECT_UNLISTED_HOST_PATH}`;
    const unlistedMark = httpsRequests.length;
    const unlistedFixtureMark = requests.length;
    const unlistedAttempt = await pluginCall(
      {
        url: unlistedUrl,
        sha256: target.sha256,
        size: target.size,
        versionCode: TARGET.versionCode,
        versionName: TARGET.versionName,
      },
      { listenProgress: false },
    );
    const unlistedWindow = await settledRequests(unlistedMark);
    const unlistedRejection = classifyUpdateRejection(unlistedAttempt);
    record({
      title: `302 to the non-allowlisted local host ${LOCAL_HTTPS_UNLISTED_HOST} is rejected by the native policy, not by TLS`,
      expected: `download-failed "${unlistedHostMessage(LOCAL_HTTPS_UNLISTED_HOST)}" classified unlisted-host`,
      actual: JSON.stringify({
        code: unlistedAttempt.code,
        message: unlistedAttempt.message,
        classification: unlistedRejection,
      }),
      pass:
        unlistedAttempt.ok === false &&
        unlistedAttempt.code === "download-failed" &&
        unlistedAttempt.message === unlistedHostMessage(LOCAL_HTTPS_UNLISTED_HOST) &&
        unlistedRejection === "unlisted-host",
    });
    record({
      title: "unlisted 302 stopped after the redirect, with no target and no adversarial-host request",
      expected: `exactly one 302 ${REDIRECT_UNLISTED_HOST_PATH} in both request logs`,
      actual: JSON.stringify({
        tls: requestLedger(unlistedWindow),
        fixture: requests.slice(unlistedFixtureMark),
      }),
      pass:
        JSON.stringify(requestLedger(unlistedWindow)) ===
          JSON.stringify([{ path: REDIRECT_UNLISTED_HOST_PATH, status: 302, bytes: 0 }]) &&
        requests.slice(unlistedFixtureMark).length === 1 &&
        requests[unlistedFixtureMark]?.path === REDIRECT_UNLISTED_HOST_PATH &&
        hostOf(requests[unlistedFixtureMark] ?? {}) === source.host &&
        !requests.slice(unlistedFixtureMark).some((entry) => entry.path === TARGET_PATH),
    });

    const downgradeUrl = `${sourceUrl}${REDIRECT_HTTP_DOWNGRADE_PATH}`;
    const downgradeMark = httpsRequests.length;
    const downgradeFixtureMark = requests.length;
    const downgradeAttempt = await pluginCall(
      {
        url: downgradeUrl,
        sha256: target.sha256,
        size: target.size,
        versionCode: TARGET.versionCode,
        versionName: TARGET.versionName,
      },
      { listenProgress: false },
    );
    const downgradeWindow = await settledRequests(downgradeMark);
    const downgradeRejection = classifyUpdateRejection(downgradeAttempt);
    record({
      title: "302 downgrade from HTTPS to plain HTTP is rejected by the native policy",
      expected: `download-failed "${HTTP_DOWNGRADE_MESSAGE}" classified http-downgrade`,
      actual: JSON.stringify({
        code: downgradeAttempt.code,
        message: downgradeAttempt.message,
        classification: downgradeRejection,
      }),
      pass:
        downgradeAttempt.ok === false &&
        downgradeAttempt.code === "download-failed" &&
        downgradeAttempt.message === HTTP_DOWNGRADE_MESSAGE &&
        downgradeRejection === "http-downgrade",
    });
    record({
      title: "downgrade 302 stopped after the redirect, before any plain-HTTP request reached the fixture",
      expected: `exactly one 302 ${REDIRECT_HTTP_DOWNGRADE_PATH} and nothing else`,
      actual: JSON.stringify({
        tls: requestLedger(downgradeWindow),
        fixture: requests.slice(downgradeFixtureMark),
      }),
      pass:
        JSON.stringify(requestLedger(downgradeWindow)) ===
          JSON.stringify([{ path: REDIRECT_HTTP_DOWNGRADE_PATH, status: 302, bytes: 0 }]) &&
        requests.slice(downgradeFixtureMark).length === 1 &&
        requests[downgradeFixtureMark]?.path === REDIRECT_HTTP_DOWNGRADE_PATH &&
        hostOf(requests[downgradeFixtureMark] ?? {}) === source.host,
    });
    notes.push(
      `redirect policy evidence: ${JSON.stringify({
        relative: requestLedger(redirectWindow),
        unlisted: {
          ok: unlistedAttempt.ok,
          code: unlistedAttempt.code,
          message: unlistedAttempt.message,
          classification: unlistedRejection,
        },
        downgrade: {
          ok: downgradeAttempt.ok,
          code: downgradeAttempt.code,
          message: downgradeAttempt.message,
          classification: downgradeRejection,
        },
      })}`,
    );
    await reconnect();
  }

  // ---- UI feed flow: install the test-feed baseline, then grant permission through settings
  adb(["uninstall", PACKAGE], { allowFailure: true, timeoutMs: 120000 });
  installApk(baseline.path);
  const afterBaseline = installedSummary();
  const appopsBaseline = adb(["shell", "appops", "get", PACKAGE, "REQUEST_INSTALL_PACKAGES"], {
    allowFailure: true,
  }).stdout.trim();
  record({
    title: `baseline ${BASELINE.versionName} test-feed build installed as a fresh install (same debug signer)`,
    expected: `${BASELINE.versionName} (${BASELINE.versionCode})`,
    actual: JSON.stringify({ afterBaseline, appopsBaseline }),
    pass:
      afterBaseline.versionCode === BASELINE.versionCode &&
      afterBaseline.versionName === BASELINE.versionName &&
      !/REQUEST_INSTALL_PACKAGES:\s*allow/i.test(appopsBaseline),
  });

  await launchApp();
  await waitForWebView();
  const dialog = await openUpdatesPanel();
  const versionLine = await waitForText(
    dialog.locator(".pideck-update__version"),
    new RegExp(`Version ${BASELINE.versionName} \\(${BASELINE.versionCode}\\)`),
    30000,
  );
  const availableLine = await waitForText(
    dialog.locator(".pideck-update__status"),
    new RegExp(`Version ${TARGET.versionName} is available`),
    45000,
  );
  record({
    title: `real UI fed the test manifest through the native feed bridge and offers ${TARGET.versionName}`,
    expected: `version line "${BASELINE.versionName} (${BASELINE.versionCode})" + "Version ${TARGET.versionName} is available"`,
    actual: JSON.stringify({ versionLine, availableLine }),
    pass: versionLine.includes(`(${BASELINE.versionCode})`) && availableLine.includes(TARGET.versionName),
    evidence: [await pageShot("ui-update-available")],
  });

  const primary = dialog.locator(".pideck-update__button--primary");
  await primary.scrollIntoViewIfNeeded().catch(() => undefined);
  await primary.click();

  // The first unknown-source install must be refused by the plugin *and* the panel must offer
  // the real Settings route plus a Retry path, with the app still on the baseline build.
  const permissionLine = await waitForText(
    dialog.locator(".pideck-update__status"),
    /install unknown apps/i,
    30000,
  );
  const permissionPrimaryLabel = ((await primary.textContent()) ?? "").trim();
  const retryButton = dialog.locator(".pideck-update__button", { hasText: /^\s*Retry\s*$/ });
  const permissionSecondaryLabel = (await retryButton.count())
    ? ((await retryButton.first().textContent()) ?? "").trim()
    : null;
  const permissionShot = await pageShot("ui-install-permission-blocked");
  record({
    title: "first unknown-source install is refused with a real Settings action and a Retry path",
    expected:
      'permission copy + primary "Open install permission settings" + secondary "Retry" + installed build unchanged',
    actual: JSON.stringify({
      permissionLine,
      permissionPrimaryLabel,
      permissionSecondaryLabel,
      installed: installedSummary(),
      appops: adb(["shell", "appops", "get", PACKAGE, "REQUEST_INSTALL_PACKAGES"], {
        allowFailure: true,
      }).stdout.trim(),
    }),
    pass:
      /install unknown apps/i.test(permissionLine) &&
      /open install permission settings/i.test(permissionPrimaryLabel) &&
      /retry/i.test(permissionSecondaryLabel ?? "") &&
      installedSummary().versionCode === BASELINE.versionCode,
    evidence: [permissionShot],
  });

  await primary.click();
  let settingsForeground = null;
  const settingsDeadline = Date.now() + 30000;
  while (Date.now() < settingsDeadline) {
    settingsForeground = foregroundActivity();
    if (settingsForeground && /settings/i.test(settingsForeground.packageName)) break;
    await sleep(1000);
  }
  record({
    title: "primary action opened the real Android unknown-sources settings screen",
    expected: "com.android.settings in the foreground",
    actual: JSON.stringify(settingsForeground),
    pass: Boolean(settingsForeground && /settings/i.test(settingsForeground.packageName)),
    evidence: [await shot("ui-install-permission-settings", { adbShot: true })],
  });

  const grant = await grantInstallPermissionInSettings();
  const appopsGranted = adb(["shell", "appops", "get", PACKAGE, "REQUEST_INSTALL_PACKAGES"], {
    allowFailure: true,
  }).stdout.trim();
  record({
    title: "real Settings switch grants PiDeck unknown-source installs",
    expected: "REQUEST_INSTALL_PACKAGES: allow",
    actual: JSON.stringify({ grant, appopsGranted }),
    pass: /REQUEST_INSTALL_PACKAGES:\s*allow/i.test(appopsGranted),
    evidence: [await shot("ui-install-permission-granted", { adbShot: true })],
  });

  adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
  let appForeground = null;
  const backDeadline = Date.now() + 30000;
  while (Date.now() < backDeadline) {
    appForeground = foregroundActivity();
    if (appForeground && appForeground.packageName === PACKAGE) break;
    await sleep(1000);
  }
  await dialog.locator(".pideck-update__status").waitFor({ state: "visible", timeout: 30000 });
  const infoAfterReturn = await page.evaluate(() => window.Capacitor.Plugins.AppUpdater.getInfo());
  record({
    title: "returning from Settings resumes the panel with the refreshed permission state",
    expected: `${PACKAGE} foreground, panel visible, installPackagesAllowed true`,
    actual: JSON.stringify({ appForeground, infoAfterReturn, panelVisible: await dialog.isVisible() }),
    pass:
      Boolean(appForeground && appForeground.packageName === PACKAGE) &&
      (await dialog.isVisible()) &&
      infoAfterReturn?.installPackagesAllowed === true,
    evidence: [await pageShot("ui-back-from-settings")],
  });

  const uiDownloadMark = httpsRequests.length;
  if (await retryButton.count()) {
    await retryButton.first().click();
  } else {
    await primary.click();
  }
  record({
    title: "Retry after the real permission grant starts the download without reinstalling",
    expected: "download begins with the baseline build still installed",
    actual: JSON.stringify(installedSummary()),
    pass: installedSummary().versionCode === BASELINE.versionCode,
  });

  const progressDeadline = Date.now() + 90000;
  let ariaPercent = null;
  while (Date.now() < progressDeadline) {
    const progress = dialog.locator(".pideck-update__progress");
    if (await progress.count()) {
      ariaPercent = Number(await progress.first().getAttribute("aria-valuenow"));
      if (ariaPercent > 0) break;
    }
    await sleep(300);
  }
  const downloadingLine = await textOf(dialog.locator(".pideck-update__status"));
  record({
    title: "UI renders live download progress after the user taps Download and install",
    expected: "progressbar with aria-valuenow > 0 and percent copy",
    actual: JSON.stringify({ ariaPercent, downloadingLine }),
    pass: Number(ariaPercent) > 0 && /downloaded/.test(downloadingLine),
    evidence: [await pageShot("ui-download-progress")],
  });

  const installingLine = await waitForText(
    dialog.locator(".pideck-update__status"),
    /System installer opened/,
    180000,
  );
  record({
    title: "UI reaches the system-installer handoff state",
    expected: '"System installer opened"',
    actual: installingLine,
    pass: /System installer opened/.test(installingLine),
    evidence: [await pageShot("ui-installer-opened")],
  });
  const uiWindow = httpsRequests.slice(uiDownloadMark);
  record({
    title: "UI install fetched the manifest, followed the 302, and pulled the full APK with the expected byte counts",
    expected: JSON.stringify({
      redirects: [{ path: REDIRECT_RELATIVE_PATH, status: 302, bytes: 0 }],
      bodies: [{ path: TARGET_PATH, status: 200, bytes: target.size }],
    }),
    actual: JSON.stringify(requestLedger(uiWindow)),
    pass:
      JSON.stringify(
        requestLedger(uiWindow.filter((entry) => entry.path === REDIRECT_RELATIVE_PATH)),
      ) === JSON.stringify([{ path: REDIRECT_RELATIVE_PATH, status: 302, bytes: 0 }]) &&
      JSON.stringify(requestLedger(uiWindow.filter((entry) => entry.path === TARGET_PATH))) ===
        JSON.stringify([{ path: TARGET_PATH, status: 200, bytes: target.size }]) &&
      uiWindow.every((entry) => hostOf(entry) === source.host) &&
      uiWindow.every((entry) => entry.path !== REDIRECT_UNLISTED_HOST_PATH),
    evidence: [await pageShot("ui-redirect-ledger")],
  });
  await sleep(2000);

  const adbInstaller = foregroundActivity();
  const uiInstallerShot = await shot("ui-system-installer", { adbShot: true });
  record({
    title: "UI download opened the real Android package installer",
    expected: "packageinstaller activity in the foreground",
    actual: JSON.stringify(adbInstaller),
    pass: Boolean(adbInstaller && /packageinstaller/i.test(adbInstaller.packageName)),
    evidence: [uiInstallerShot],
  });

  log("confirming the system install dialog");
  const beforeConfirmShot = await shot("system-installer-before-confirm", { adbShot: true });
  const installResult = await confirmSystemInstall();
  const confirmedShot = await shot("system-installer-after-confirm", { adbShot: true });
  record({
    title: `tapping Update/Install in the system installer applies the verified ${TARGET.versionName} test APK`,
    expected: `versionCode ${TARGET.versionCode}`,
    actual: JSON.stringify(installResult),
    pass: installResult.installed === true,
    evidence: [beforeConfirmShot, confirmedShot],
  });

  const upgraded = installedSummary();
  record({
    title: "installed versionCode changed only after the system confirmation",
    expected: `${TARGET.versionName} (${TARGET.versionCode})`,
    actual: JSON.stringify(upgraded),
    pass:
      upgraded.versionCode === TARGET.versionCode &&
      upgraded.versionName === TARGET.versionName,
  });

  await launchApp();
  await waitForWebView();
  const upgradedDialog = await openUpdatesPanel();
  const upgradedLine = await waitForText(
    upgradedDialog.locator(".pideck-update__version"),
    new RegExp(`Version ${TARGET.versionName} \\(${TARGET.versionCode}\\)`),
    30000,
  );
  record({
    title: "relaunched app reports the upgraded version in the update panel",
    expected: `Version ${TARGET.versionName} (${TARGET.versionCode})`,
    actual: upgradedLine,
    pass: upgradedLine.includes(`(${TARGET.versionCode})`),
    evidence: [await pageShot("ui-after-upgrade")],
  });

  if (source.mode === "local-https") {
    const allowedPaths = new Set([
      HEALTH_PATH,
      "/pideck-mobile-update.json",
      TARGET_PATH,
      "/app/target-truncated.apk",
      "/app/target-corrupt.apk",
      "/app/old.apk",
      "/app/wrong-signer.apk",
      REDIRECT_RELATIVE_PATH,
      REDIRECT_UNLISTED_HOST_PATH,
      REDIRECT_HTTP_DOWNGRADE_PATH,
    ]);
    const expectedCounts = {
      [TARGET_PATH]: 3,
      [REDIRECT_RELATIVE_PATH]: 2,
      [REDIRECT_UNLISTED_HOST_PATH]: 1,
      [REDIRECT_HTTP_DOWNGRADE_PATH]: 1,
    };
    const counts = {};
    for (const entry of httpsRequests) counts[entry.path] = (counts[entry.path] ?? 0) + 1;
    const forbidden = httpsRequests.filter((entry) => !allowedPaths.has(entry.path));
    const unlistedHost = httpsRequests.filter(
      (entry) => hostOf(entry) === LOCAL_HTTPS_UNLISTED_HOST,
    );
    const foreignHost = httpsRequests.filter((entry) => hostOf(entry) !== source.host);
    const countMismatch = Object.entries(expectedCounts)
      .filter(([path, expected]) => counts[path] !== expected)
      .map(([path, expected]) => ({ path, expected, actual: counts[path] ?? 0 }));
    const fixtureTargetHits = requests.filter((entry) => entry.path === TARGET_PATH).length;
    artifacts.requestLedger = {
      counts,
      expectedCounts,
      forbidden: forbidden.map((entry) => entry.path),
      unlistedHostRequests: unlistedHost.length,
      foreignHosts: [...new Set(foreignHost.map((entry) => hostOf(entry)))],
      countMismatch,
      fixtureTargetHits,
    };
    record({
      title: "the whole run requested only allow-listed paths, all through the allow-listed host",
      expected: `${JSON.stringify(expectedCounts)} and no other path`,
      actual: JSON.stringify(artifacts.requestLedger),
      pass:
        forbidden.length === 0 &&
        unlistedHost.length === 0 &&
        foreignHost.length === 0 &&
        countMismatch.length === 0 &&
        (counts[HEALTH_PATH] ?? 0) >= 1 &&
        (counts["/pideck-mobile-update.json"] ?? 0) >= 1,
    });
    record({
      title: "no plain-HTTP request reached the fixture: every target body there came through the TLS proxy",
      expected: `fixture target hits === TLS target hits (${counts[TARGET_PATH] ?? 0})`,
      actual: JSON.stringify({ fixtureTargetHits, tlsTargetHits: counts[TARGET_PATH] ?? 0 }),
      pass: fixtureTargetHits === (counts[TARGET_PATH] ?? 0),
    });
  }

  writeFileSync(
    join(dirs.evidence, "server-requests.json"),
    JSON.stringify(requests, null, 2),
  );
  notes.push(
    `server bytes: ${JSON.stringify(
      requests.filter((request) => request.path.endsWith(".apk")).map((request) => ({
        path: request.path,
        bytes: request.bytes,
        status: request.status,
      })),
    )}`,
  );
}

function lastProgress(progress) {
  if (!Array.isArray(progress) || progress.length === 0) return null;
  return progress[progress.length - 1];
}

// --------------------------------------------------------------------------- cleanup

function filesContaining(root, needle) {
  const hits = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(js|html|json|css|txt|map)$/.test(entry.name)) {
        if (readFileSync(path, "utf8").includes(needle)) hits.push(relative(root, path));
      }
    }
  };
  walk(root);
  return hits;
}

async function cleanup() {
  if (snapshot && !snapshotRestored) {
    let needle = null;
    try {
      const url = source?.url ?? artifacts.tunnel?.url;
      needle = url ? new URL(url).hostname : null;
    } catch {
      needle = null;
    }
    try {
      const results = snapshot.restore();
      snapshotRestored = true;
      record({
        title: "temporary product-version changes were restored to the original bytes",
        expected: snapshot.entries
          .map(
            (entry) =>
              `${entry.key}: ${entry.kind}${entry.sha256 ? ` sha256=${entry.sha256}` : ""}`,
          )
          .join("; "),
        actual: JSON.stringify(results.map((result) => ({ key: result.key, restored: result.restored }))),
        pass: results.every((result) => result.restored === "identical" || result.restored === "absent"),
      });
      const leaked = needle
        ? [
            ...filesContaining(ASSETS, needle).map((path) => `assets/${path}`),
            ...filesContaining(DIST, needle).map((path) => `dist/${path}`),
          ]
        : [];
      record({
        title: "restored web assets/dist no longer reference the temporary tunnel",
        expected: `no ${needle ?? "temporary tunnel host"}`,
        actual: leaked.length ? JSON.stringify(leaked) : "clean",
        pass: leaked.length === 0,
      });
      if (source?.mode === "local-https") {
        const trust = debugTrustFilesAreDebugOnly(ANDROID_APP);
        record({
          title: "temporary test CA trust is gone from the source tree",
          expected: "src/debug absent again; src/main manifest unchanged; no release trust",
          actual: JSON.stringify({ ...trust, debugSourceExists: existsSync(ANDROID_DEBUG_SOURCE) }),
          pass:
            !existsSync(ANDROID_DEBUG_SOURCE) &&
            trust.mainManifestHasNetworkSecurityConfig === false &&
            trust.releaseSourceSetExists === false,
        });
      }
      const stableFeed = filesContaining(DIST, "mobile-stable/pideck-mobile-update.json");
      record({
        title: "restored web bundle still points at the production mobile-stable feed",
        expected: "a dist asset referencing mobile-stable/pideck-mobile-update.json",
        actual: JSON.stringify(stableFeed),
        pass: stableFeed.length > 0,
      });
    } catch (error) {
      record({
        title: "temporary product-version changes were restored to the original bytes",
        expected: "byte-identical restore of build.gradle, assets, dist and the debug APK",
        actual: String(error?.message ?? error),
        pass: false,
      });
    }
  }

  await stopLocalHttps();
  // Delete the run's own credentials even when the workspace directory pre-existed (a run that
  // crashed earlier must not leave a trustable CA behind).
  if (localHttpsCertificate) removeTestCertificate(localHttpsCertificate);
  await stopTunnel();
  if (fixtureServer) {
    await fixtureServer.close();
    fixtureServer = null;
  }

  if (!opts.keepInstalled && deviceReady && delivery) {
    try {
      const current = installedSummary();
      if (
        current.versionCode !== delivery.versionCode ||
        current.versionName !== delivery.versionName
      ) {
        adb(["uninstall", PACKAGE], { allowFailure: true, timeoutMs: 120000 });
        installApk(DELIVERY_APK);
      }
      const restored = installedSummary();
      let pulledSha = null;
      const pmPath = adb(["shell", "pm", "path", PACKAGE], { allowFailure: true })
        .stdout.trim()
        .split("\n")[0]
        .replace(/^package:/, "");
      if (pmPath) {
        const pulled = join(dirs.tmp, "installed-delivery.apk");
        const pull = run(adbPath, ["-s", serial, "pull", pmPath, pulled], {
          allowFailure: true,
          timeoutMs: 180000,
        });
        if (pull.status === 0 && existsSync(pulled)) pulledSha = sha256File(pulled);
        rmSync(pulled, { force: true });
      }
      record({
        title: `emulator is left on the delivery build ${delivery.versionName} (${delivery.versionCode})`,
        expected: `${delivery.versionName} (${delivery.versionCode}) sha256=${delivery.sha256}`,
        actual: JSON.stringify({ restored, pulledSha }),
        pass:
          restored.versionCode === delivery.versionCode &&
          restored.versionName === delivery.versionName &&
          pulledSha === delivery.sha256,
      });
    } catch (error) {
      record({
        title: "emulator is left on the delivery build",
        expected: `${delivery.versionName} (${delivery.versionCode})`,
        actual: String(error?.message ?? error),
        pass: false,
      });
    }
  }

  if (delivery) {
    const deliveryAfter = apkInfo(DELIVERY_APK);
    record({
      title: "delivery package was not modified by the test",
      expected: delivery.sha256,
      actual: deliveryAfter.sha256,
      pass: deliveryAfter.sha256 === delivery.sha256,
    });
  }

  // Remove test APKs (byproducts), private keys, the temporary feed server and tunnel state;
  // keep hashes and request logs in the report. Only directories this run created are ours to
  // delete, and the backup is removed only after a verified restore, so a failed run leaves the
  // original bytes recoverable.
  const remove = [dirs.apks, serverRoot, dirs.tmp].filter((dir) => ownedDirs.includes(dir));
  if (snapshotRestored && snapshot && !backupRootExisted) remove.push(snapshot.backupRoot);
  for (const dir of remove) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      log(`WARN could not remove ${dir}: ${error.message}`);
    }
  }

  if (device) {
    await device.close().catch(() => undefined);
    device = null;
  }
  page = null;

  if (localHttpsCertificate) {
    const keyPaths = [localHttpsCertificate.caKeyPath, localHttpsCertificate.serverKeyPath];
    const remaining = keyPaths.filter((path) => existsSync(path));
    record({
      title: "temporary test CA and server private keys were removed with the workspace",
      expected: `removed: ${keyPaths.join(", ")}`,
      actual: remaining.length ? `still present: ${remaining.join(", ")}` : "all removed",
      pass: remaining.length === 0,
    });
  }
}

function writeReports(fatalError) {
  ensureDir(dirs.evidence);
  const passed = cases.filter((item) => item.pass).length;
  const failed = cases.length - passed;
  const report = {
    generatedAt: new Date().toISOString(),
    scope: "Real Android WebView + native AppUpdater plugin + system package installer",
    serial,
    device: {
      model: adb(["shell", "getprop", "ro.product.model"], { allowFailure: true }).stdout.trim(),
      android: adb(["shell", "getprop", "ro.build.version.release"], { allowFailure: true }).stdout.trim(),
      sdk: adb(["shell", "getprop", "ro.build.version.sdk"], { allowFailure: true }).stdout.trim(),
    },
    toolchain: {
      jdk: JDK_HOME,
      sdk: PROJECT_SDK,
      gradleHome: GRADLE_HOME,
      buildTools: buildToolsDir(),
    },
    tunnel: artifacts.tunnel,
    updateSource: source && {
      ...source,
      httpsRequests: source.mode === "local-https" ? httpsRequests : undefined,
    },
    feed: artifacts.feed,
    defaultFeedProbe: artifacts.defaultFeed,
    buildScans: artifacts.buildScans,
    requestLedger: artifacts.requestLedger,
    builds: artifacts.builds,
    serverRequests: requests,
    cases,
    notes,
    fatalError: fatalError ? String(fatalError?.stack ?? fatalError) : null,
    summary: { total: cases.length, passed, failed, ok: failed === 0 && !fatalError },
  };
  if (fatalError) {
    report.cases.push({
      id: report.cases.length + 1,
      title: "fatal setup error",
      pass: false,
      expected: "the acceptance run completes",
      actual: String(fatalError?.message ?? fatalError),
    });
    report.summary.total += 1;
    report.summary.failed += 1;
    report.summary.ok = false;
  }
  writeFileSync(join(dirs.evidence, "report.json"), JSON.stringify(report, null, 2));

  const lines = [];
  lines.push("# PiDeck Mobile updater acceptance (real device)", "");
  lines.push(`- When: ${report.generatedAt}`);
  lines.push(`- Emulator: ${serial} — ${report.device.model}, Android ${report.device.android} (SDK ${report.device.sdk})`);
  lines.push(`- Scope: ${report.scope}`);
  lines.push(
    `- Versions: project ${projectVersions.versionName} (${projectVersions.versionCode}); ` +
      `temporary test baseline ${BASELINE.versionName} (${BASELINE.versionCode}) → ` +
      `target ${TARGET.versionName} (${TARGET.versionCode}) — NOT a production release`,
  );
  lines.push(
    `- Delivery: ${DELIVERY_APK} sha256=${delivery?.sha256 ?? "(not inspected)"} signer=${delivery?.signerSha256 ?? "(not inspected)"}`,
  );
  lines.push(
    `- Delivery source: ${deliveryPlan.overridden ? `explicit override (auto ${deliveryPlan.auto})` : "auto-matched to the project version"}`,
  );
  lines.push(
    `- Pre-run snapshot: ${snapshot ? snapshot.entries.map((entry) => `${entry.key}=${entry.kind}${entry.sha256 ? `:${entry.sha256}` : ""}`).join(", ") : "(not captured)"}`,
  );
  lines.push(`- Test source: ${report.feed?.url ?? "(none)"}`);
  if (report.requestLedger) {
    lines.push(`- Request ledger: ${JSON.stringify(report.requestLedger)}`);
  }
  lines.push(`- APK scans: ${JSON.stringify(report.buildScans ?? [])}`);
  lines.push(
    `- Update source: ${report.updateSource ? `${report.updateSource.mode} ${report.updateSource.url} (${report.updateSource.host})` : "(none)"}`,
  );
  lines.push(`- Tunnel: ${report.tunnel?.url ?? "(none)"}${report.tunnel?.reused ? " (reused)" : ""}`);
  lines.push(`- Default public feed probe: ${JSON.stringify(report.defaultFeedProbe?.attempts ?? [])}`);
  lines.push("");
  lines.push(`**Summary: ${report.summary.passed}/${report.summary.total} passed**`);
  lines.push("");
  lines.push("| # | Case | Result | Evidence |");
  lines.push("|---|---|---|---|");
  for (const item of report.cases) {
    const evidence = (item.evidence ?? [])
      .filter(Boolean)
      .map((path) => `\`${relative(workspace, path)}\``)
      .join(", ");
    lines.push(
      `| ${item.id} | ${item.title.replace(/\|/g, "\\|")} | ${item.pass ? "PASS" : "FAIL"} | ${evidence || ""} |`,
    );
  }
  lines.push("");
  lines.push("## Rejection evidence");
  for (const item of report.cases.filter((entry) => !entry.pass)) {
    lines.push(`### ${item.id}. ${item.title}`, "", `- expected: ${item.expected}`, `- actual: ${item.actual}`, "");
  }
  lines.push("## Builds");
  for (const build of report.builds) {
    lines.push(
      `- ${build.role ?? "build"}: ${build.versionName} (${build.versionCode}) ` +
        `sha256=${build.sha256} size=${build.size} signer=${build.signerSha256}`,
    );
  }
  lines.push("", "## Notes", ...notes.map((note) => `- ${note}`), "");
  writeFileSync(join(dirs.evidence, "REPORT.md"), lines.join("\n"));
  return report;
}

// --------------------------------------------------------------------------- entry

let exitCode = 0;
let fatalError = null;
try {
  await main();
} catch (error) {
  fatalError = error;
  log(`FATAL ${error?.stack ?? error}`);
  exitCode = 1;
} finally {
  try {
    await cleanup();
    const report = writeReports(fatalError);
    log(
      `\nreport: ${join(workspace, "evidence", "REPORT.md")}\n` +
        `summary: ${report.summary.passed}/${report.summary.total} passed, ${report.summary.failed} failed`,
    );
    if (!report.summary.ok) exitCode = 1;
  } catch (error) {
    log(`FATAL during cleanup: ${error?.stack ?? error}`);
    exitCode = 1;
  }
}
process.exit(exitCode);
