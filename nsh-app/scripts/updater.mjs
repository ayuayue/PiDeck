#!/usr/bin/env node
/**
 * PiDeck NSH 热更新与发布脚本（真实签名 + 增量补丁 + 本地测试源 + CI 清单生成）。
 *
 * 常用本地闭环：
 *   1. 初始化密钥并写入 nsh.json 公钥（首次执行一次）：
 *        node scripts/updater.mjs init-keys
 *   2. 打包可安装的基座应用（Windows setup.exe + zip，并记录基座历史用于后续增量补丁）：
 *        node scripts/updater.mjs package-base
 *   3. 安装并启动打包好的 PiDeck.exe，在「设置 → 软件更新」填入本地源 http://127.0.0.1:4173/latest.json
 *   4. 修改前端 UI / 功能代码后，一键生成签名 .nshpkg + 增量 .nshpatch + latest.json 并启动本地更新服务：
 *        node scripts/updater.mjs publish-hot --notes "新功能说明" --serve
 *   5. 如果修改了 Rust 原生扩展或外壳版本，一键打包外壳并生成二进制增量补丁：
 *        node scripts/updater.mjs publish-shell --version 0.2.0 --notes "外壳升级" --serve
 *   6. 仅启动本地更新源服务器（支持 HTTP Range 断点续传与实时日志）：
 *        node scripts/updater.mjs serve --port 4173
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NSH_JSON_PATH = join(APP_DIR, "nsh.json");
const DEFAULT_KEYS_DIR = join(APP_DIR, ".nsh-updater-keys");
const DEFAULT_FEED_DIR = join(APP_DIR, ".nsh-update-feed");
const NSH_BIN = process.env.NSH_BIN || "nsh";

const GITHUB_REPO = "ayuayue/PiDeck";
const GITHUB_STABLE_FEED_URL = `https://github.com/${GITHUB_REPO}/releases/download/nsh-latest/latest.json`;
const GITHUB_BETA_FEED_URL = `https://github.com/${GITHUB_REPO}/releases/download/nsh-beta/latest.json`;

const USAGE = `PiDeck NSH 热更新与发布工具

用法：node scripts/updater.mjs <命令> [选项]

命令：
  本机开发请运行 node scripts/local-updater.mjs，自动监听并发布到 127.0.0.1:4173
  init-keys      生成 manifest / root / release 签名密钥与证书，并将公钥写入 nsh.json
  package-base   打包当前平台基座安装包，并归档基座 .zip 与 build .nshpkg 供后续增量补丁使用
  publish-hot    打包签名 .nshpkg 热更包，自动与历史包生成 .nshpatch 增量补丁与 latest.json(.sig)
  publish-shell  打包/收集平台外壳包，自动生成二进制增量补丁与 latest.json(.sig)（支持 CI 模式）
  serve          启动本地更新源 HTTP 服务（支持 Range 续传、实时打印请求与实际下载字节数）
  status         查看当前 nsh.json 版本、签名密钥和本地发布源状态

常用选项：
  --version <semver>       指定版本号（默认读 nsh.json 的 version）
  --build <n>              指定热更 build 号（publish-hot 默认自动递增）
  --notes <文本或文件路径>  发布说明（纯文本字符串或 .md/.txt 文件路径）
  --keys-dir <dir>         密钥目录（默认 nsh-app/.nsh-updater-keys）
  --feed-dir <dir>         本地发布源目录（默认 nsh-app/.nsh-update-feed）
  --out <dir>              直接指定清单输出目录（覆盖 <feed-dir>/current，适合 CI）
  --base-url <url>         清单内资产 URL 前缀（GitHub Release 用 releases/download/<tag>/）
  --archives <dir>         publish-shell 使用已打包好的平台归档目录（CI 多平台汇聚）
  --previous-dir <dir>     上一版平台归档目录（用于生成外壳增量补丁）
  --previous-pkg <file>    上一版 .nshpkg 文件路径（可多次传入）
  --include-package        publish-shell 时同时发布 .nshpkg 热更包
  --skip-installer         Windows 打包时跳过 Inno Setup 安装包，仅生成 zip
  --serve                  发布完成后直接启动本地 HTTP 更新源服务
  --port <n>               serve 监听端口（默认 4173）
  --host <addr>            serve 监听地址（默认 127.0.0.1）
  --days <n>               init-keys 证书有效天数（默认 3650）
  --force                  init-keys 允许覆盖已有密钥
`;

function readConfig(appDir = APP_DIR) {
  return JSON.parse(readFileSync(join(appDir, "nsh.json"), "utf8"));
}

// NSH 的 windows 权限不包含重启，缺少 application 时重启请求会被静默拒绝。
export function requireRestartCapability(capabilities, hint = "请在 nsh.json 中启用 capabilities.application") {
  if (capabilities?.application !== true) throw new Error(`缺少应用重启权限 capabilities.application。${hint}`);
}

/** 包文件名会写进更新清单 URL；NSH 拒绝含空格的 URI。 */
export function packageFileName(config, version, build) {
  const appName = String(config.name || "PiDeck").trim().replace(/\s+/g, "-");
  return `${appName}-${version}-b${build}.nshpkg`;
}

function writeConfig(config) {
  writeFileSync(NSH_JSON_PATH, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function run(command, args = [], options = {}) {
  const { cwd = APP_DIR, env = process.env, capture = false, quiet = false } = options;
  if (!quiet) {
    const shown = args.map((a) => (/[\s"]/u.test(a) ? JSON.stringify(a) : a));
    console.log(`\n$ ${command} ${shown.join(" ")}`);
  }
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = capture ? `\n${result.stdout || ""}\n${result.stderr || ""}` : "";
    throw new Error(`命令执行失败（exit ${result.status}）：${command} ${args.join(" ")}${detail}`);
  }
  return result;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {
    command: command || "help",
    version: "",
    build: 0,
    notes: "",
    keysDir: DEFAULT_KEYS_DIR,
    feedDir: DEFAULT_FEED_DIR,
    outDir: "",
    baseUrl: "",
    archivesDir: "",
    previousDir: "",
    previousPackages: [],
    includePackage: false,
    skipInstaller: false,
    serve: false,
    port: 4173,
    host: "127.0.0.1",
    days: 3650,
    force: false,
  };
  const take = (i) => {
    if (i + 1 >= rest.length) throw new Error(`参数 ${rest[i]} 缺少值`);
    return rest[i + 1];
  };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    switch (arg) {
      case "--version":
        opts.version = take(i).trim().replace(/^nsh-v/, "").replace(/^v/, "");
        i++;
        break;
      case "--build":
        opts.build = Number.parseInt(take(i), 10);
        if (!Number.isInteger(opts.build) || opts.build <= 0) {
          throw new Error(`--build 必须是正整数，实际为：${rest[i + 1]}`);
        }
        i++;
        break;
      case "--notes":
        opts.notes = take(i);
        i++;
        break;
      case "--keys-dir":
        opts.keysDir = resolve(take(i));
        i++;
        break;
      case "--feed-dir":
        opts.feedDir = resolve(take(i));
        i++;
        break;
      case "--out":
        opts.outDir = resolve(take(i));
        i++;
        break;
      case "--base-url":
        opts.baseUrl = take(i).trim();
        i++;
        break;
      case "--archives":
        opts.archivesDir = resolve(take(i));
        i++;
        break;
      case "--previous-dir":
        opts.previousDir = resolve(take(i));
        i++;
        break;
      case "--previous-pkg":
        opts.previousPackages.push(resolve(take(i)));
        i++;
        break;
      case "--include-package":
        opts.includePackage = true;
        break;
      case "--skip-installer":
        opts.skipInstaller = true;
        break;
      case "--serve":
        opts.serve = true;
        break;
      case "--port":
        opts.port = Number.parseInt(take(i), 10);
        if (!Number.isInteger(opts.port) || opts.port <= 0 || opts.port > 65535) {
          throw new Error(`--port 必须是 1..65535，实际为：${rest[i + 1]}`);
        }
        i++;
        break;
      case "--host":
        opts.host = take(i).trim();
        i++;
        break;
      case "--days":
        opts.days = Number.parseInt(take(i), 10);
        i++;
        break;
      case "--force":
        opts.force = true;
        break;
      case "-h":
      case "--help":
        opts.command = "help";
        break;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  return opts;
}

function keyPaths(keysDir) {
  return {
    manifestSecret: join(keysDir, "manifest.secret"),
    manifestPub: join(keysDir, "manifest.pub"),
    rootSecret: join(keysDir, "root.secret"),
    rootPub: join(keysDir, "root.pub"),
    releaseSecret: join(keysDir, "release.secret"),
    releasePub: join(keysDir, "release.pub"),
    releaseCert: join(keysDir, "release.cert"),
  };
}

function requireKeys(keysDir, needRelease = true) {
  const keys = keyPaths(keysDir);
  const missing = [];
  if (!existsSync(keys.manifestSecret)) missing.push(keys.manifestSecret);
  if (needRelease) {
    if (!existsSync(keys.releaseSecret)) missing.push(keys.releaseSecret);
    if (!existsSync(keys.releaseCert)) missing.push(keys.releaseCert);
  }
  if (missing.length > 0) {
    throw new Error(
      `缺少更新签名密钥：\n  - ${missing.join("\n  - ")}\n请先执行：node scripts/updater.mjs init-keys`,
    );
  }
  return keys;
}

export function readFeedState(feedDir) {
  const file = join(feedDir, "state.json");
  if (!existsSync(file)) {
    return { lastBuild: 0, packages: [], shells: [] };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return {
      lastBuild: Number(parsed.lastBuild || 0),
      packages: Array.isArray(parsed.packages) ? parsed.packages : [],
      shells: Array.isArray(parsed.shells) ? parsed.shells : [],
    };
  } catch {
    return { lastBuild: 0, packages: [], shells: [] };
  }
}

function writeFeedState(feedDir, state) {
  mkdirSync(feedDir, { recursive: true });
  writeFileSync(join(feedDir, "state.json"), `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function materializeNotesFile(notesInput, tempDir, fallbackText) {
  const text = (notesInput || "").trim();
  if (text && existsSync(text) && statSync(text).isFile()) {
    return resolve(text);
  }
  mkdirSync(tempDir, { recursive: true });
  const file = join(tempDir, "notes.md");
  writeFileSync(file, `${text || fallbackText}\n`, "utf8");
  return file;
}

/**
 * 将 package.mjs 产出的归档名（如 PiDeck-0.2.0-win-x64.zip）映射为
 * nsh update-manifest 识别的规范名（如 PiDeck-0.2.0-windows-x86_64.zip）。
 */
function canonicalArchiveName(fileName) {
  const match = fileName.match(
    /^(.+)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-(win|windows|macos|linux)-(x64|x86_64|arm64|aarch64)\.(zip|tar\.gz)$/i,
  );
  if (!match) return null;
  const [, name, version, rawOs, rawArch, ext] = match;
  const osMap = { win: "windows", windows: "windows", macos: "macos", linux: "linux" };
  const archMap = { x64: "x86_64", x86_64: "x86_64", arm64: "aarch64", aarch64: "aarch64" };
  const os = osMap[rawOs.toLowerCase()];
  const arch = archMap[rawArch.toLowerCase()];
  if (!os || !arch) return null;
  return {
    name,
    version,
    platform: `${os}-${arch}`,
    ext: ext.toLowerCase(),
    canonicalName: `${name}-${version}-${os}-${arch}.${ext.toLowerCase()}`,
  };
}

function collectCanonicalArchives(srcDir, destDir) {
  if (!srcDir || !existsSync(srcDir)) return [];
  mkdirSync(destDir, { recursive: true });
  const seen = new Map();
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const parsed = canonicalArchiveName(entry.name);
    if (!parsed) continue;
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(destDir, parsed.canonicalName);
    if (resolve(srcPath) !== resolve(dstPath)) {
      copyFileSync(srcPath, dstPath);
    }
    seen.set(parsed.platform, { ...parsed, path: dstPath, originalName: entry.name });
  }
  return [...seen.values()];
}

function printManifestSummary(outDir) {
  const manifestPath = join(outDir, "latest.json");
  if (!existsSync(manifestPath)) return;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  console.log("\n================ 更新清单摘要 ================");
  console.log(`输出目录：${outDir}`);
  console.log(`清单版本：v${manifest.version}`);
  if (manifest.package) {
    const pkg = manifest.package;
    const fullSize = Number(pkg.size || 0);
    console.log(`热更代码包：${pkg.url}（v${pkg.version} · build ${pkg.build} · 全量 ${formatBytes(fullSize)}）`);
    const deltas = Array.isArray(pkg.deltas) ? pkg.deltas : [];
    if (deltas.length > 0) {
      for (const delta of deltas) {
        const dSize = Number(delta.size || 0);
        const saved = fullSize > 0 ? Math.max(0, Math.round((1 - dSize / fullSize) * 100)) : 0;
        console.log(`  ↳ 增量补丁：${delta.url}（${formatBytes(dSize)}，相比全量节省 ${saved}%）`);
      }
    } else {
      console.log("  ↳ 增量补丁：暂无（首次热更包无历史基线；发布下一版 build 时将自动生成 .nshpatch）");
    }
  }
  const platforms = manifest.platforms && typeof manifest.platforms === "object" ? Object.entries(manifest.platforms) : [];
  if (platforms.length > 0) {
    console.log("外壳平台包：");
    for (const [platform, asset] of platforms) {
      const fullSize = Number(asset.size || 0);
      console.log(`  - ${platform}: ${asset.url}（全量 ${formatBytes(fullSize)}）`);
      const deltas = Array.isArray(asset.deltas) ? asset.deltas : [];
      for (const delta of deltas) {
        const dSize = Number(delta.size || 0);
        const saved = fullSize > 0 ? Math.max(0, Math.round((1 - dSize / fullSize) * 100)) : 0;
        console.log(`      ↳ 增量补丁：${delta.url}（${formatBytes(dSize)}，节省 ${saved}%）`);
      }
    }
  }
  console.log("==============================================");
}

export function initSigningKeys(opts, appId) {
  const keys = keyPaths(opts.keysDir);
  mkdirSync(opts.keysDir, { recursive: true, mode: 0o700 });
  const alreadyExists = existsSync(keys.manifestSecret) && existsSync(keys.rootSecret) && existsSync(keys.releaseSecret) && existsSync(keys.releaseCert);
  if (!alreadyExists || opts.force) {
    if (opts.force) {
      for (const file of Object.values(keys)) rmSync(file, { force: true });
    }
    run(NSH_BIN, ["keygen", "manifest"], { cwd: opts.keysDir });
    run(NSH_BIN, ["keygen", "root"], { cwd: opts.keysDir });
    run(NSH_BIN, ["keygen", "release"], { cwd: opts.keysDir });
    run(
      NSH_BIN,
      [
        "certify",
        "--root",
        keys.rootSecret,
        "--key",
        keys.releasePub,
        "--apps",
        appId,
        "--days",
        String(opts.days),
        "--out",
        keys.releaseCert,
      ],
      { cwd: opts.keysDir },
    );
  }

  return keys;
}

function cmdInitKeys(opts) {
  const config = readConfig();
  const keys = initSigningKeys(opts, String(config.id || "com.ayuayue.pi-desktop").trim());
  const manifestPub = readFileSync(keys.manifestPub, "utf8").trim();
  const rootPub = readFileSync(keys.rootPub, "utf8").trim();
  config.updater = {
    url: GITHUB_STABLE_FEED_URL,
    channels: {
      stable: GITHUB_STABLE_FEED_URL,
      beta: GITHUB_BETA_FEED_URL,
    },
    source: "runtime",
    allowHttp: true,
    publicKey: manifestPub,
    packages: {
      roots: [rootPub],
      source: "runtime",
      allowHttp: true,
    },
  };
  writeConfig(config);

  console.log("\n已完成 NSH 更新签名配置：");
  console.log(`  - 私钥目录（已 gitignore，请勿提交）：${opts.keysDir}`);
  console.log(`  - manifest 公钥已写入 nsh.json updater.publicKey：${manifestPub}`);
  console.log(`  - root 公钥已写入 nsh.json updater.packages.roots：${rootPub}`);
  console.log("\n后续如需启用 GitHub Releases 自动签名发布，可将以下 3 个文件内容配置到仓库 Secrets：");
  console.log(`  - NSH_MANIFEST_SECRET  ← ${keys.manifestSecret}`);
  console.log(`  - NSH_RELEASE_SECRET   ← ${keys.releaseSecret}`);
  console.log(`  - NSH_RELEASE_CERT     ← ${keys.releaseCert}`);
}

function cmdPackageBase(opts) {
  const config = readConfig();
  const keys = requireKeys(opts.keysDir, true);
  const version = opts.version || String(config.version || "0.1.0");
  const build = opts.build || Number(config.build || 1);
  const distDir = join(APP_DIR, "dist");

  const pkgArgs = [join(APP_DIR, "scripts", "package.mjs"), "--version", version, "--build", String(build), "--out", distDir];
  if (opts.skipInstaller) pkgArgs.push("--skip-installer");
  run(process.execPath, pkgArgs, { cwd: APP_DIR });

  // 归档当前基座的外壳包与 build .nshpkg，便于后续直接产出增量补丁。
  const historyShellsDir = join(opts.feedDir, "history", "shells", `v${version}-b${build}`);
  const historyPkgsDir = join(opts.feedDir, "history", "packages");
  mkdirSync(historyShellsDir, { recursive: true });
  mkdirSync(historyPkgsDir, { recursive: true });

  const canonicalArchives = collectCanonicalArchives(distDir, historyShellsDir);
  const basePkgPath = join(historyPkgsDir, `${config.name || "PiDeck"}-${version}-b${build}.nshpkg`);
  run(
    NSH_BIN,
    [
      "publish",
      "--key",
      keys.releaseSecret,
      "--cert",
      keys.releaseCert,
      "--app-version",
      version,
      "--build",
      String(build),
      "-o",
      basePkgPath,
      ".",
    ],
    { cwd: APP_DIR },
  );

  const state = readFeedState(opts.feedDir);
  state.lastBuild = Math.max(state.lastBuild, build);
  state.packages = [
    ...state.packages.filter((item) => item.build !== build),
    { version, build, file: basePkgPath, createdAt: Date.now() },
  ].sort((a, b) => a.build - b.build);
  if (canonicalArchives.length > 0) {
    state.shells = [
      ...state.shells.filter((item) => item.version !== version || item.build !== build),
      { version, build, dir: historyShellsDir, platforms: canonicalArchives.map((a) => a.platform), createdAt: Date.now() },
    ];
  }
  writeFeedState(opts.feedDir, state);

  console.log("\n基座打包与历史归档完成：");
  console.log(`  - 安装包目录：${distDir}`);
  console.log(`  - 基座热更包归档：${basePkgPath}`);
  console.log(`  - 下一步：安装并打开打包好的应用 → 设置「软件更新」自定义更新源为 http://127.0.0.1:${opts.port}/latest.json`);
  console.log(`           改动前端代码后运行：node scripts/updater.mjs publish-hot --notes "测试热更新" --serve`);
}

// 基座也从同一份源码生成临时清单，只提取依赖，不归档或推进更新源。
export function buildHotManifest(opts, appDir) {
  const config = readConfig(appDir);
  const keys = requireKeys(opts.keysDir, true);
  const state = readFeedState(opts.feedDir);
  const version = opts.version || String(config.version || "0.1.0");
  const build = opts.build || Math.max(Number(config.build || 1), state.lastBuild) + 1;
  const outDir = opts.outDir || join(opts.feedDir, "current");
  const historyPkgsDir = join(opts.feedDir, "history", "packages");
  const tmpDir = join(opts.feedDir, ".tmp");
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  mkdirSync(historyPkgsDir, { recursive: true });

  const pkgFileName = packageFileName(config, version, build);
  const pkgOutPath = join(outDir, pkgFileName);
  const pkgHistoryPath = join(historyPkgsDir, pkgFileName);

  run(
    NSH_BIN,
    [
      "publish",
      "--key",
      keys.releaseSecret,
      "--cert",
      keys.releaseCert,
      "--app-version",
      version,
      "--build",
      String(build),
      "-o",
      pkgOutPath,
      ".",
    ],
    { cwd: appDir },
  );
  if (opts.verifyRoot) run(NSH_BIN, ["verify", "--root", opts.verifyRoot, pkgOutPath], { cwd: appDir });

  const prevCandidates = [
    ...opts.previousPackages,
    ...state.packages
      .filter((item) => item.build < build && item.file && existsSync(item.file))
      .slice(-3)
      .map((item) => item.file),
  ];
  const uniquePrev = [...new Set(prevCandidates.map((p) => resolve(p)))].filter(
    (p) => existsSync(p) && resolve(p) !== resolve(pkgOutPath) && resolve(p) !== resolve(pkgHistoryPath),
  );

  const notesFile = materializeNotesFile(
    opts.notes,
    tmpDir,
    `代码热更新 v${version} (build ${build})`,
  );

  const manifestArgs = [
    "update-manifest",
    "--package",
    pkgOutPath,
    "--key",
    keys.manifestSecret,
    "--notes",
    notesFile,
    "-o",
    outDir,
  ];
  if (opts.baseUrl) manifestArgs.push("--base-url", opts.baseUrl);
  for (const prev of uniquePrev) {
    manifestArgs.push("--previous-package", prev);
  }
  run(NSH_BIN, manifestArgs, { cwd: appDir });
  const pkg = JSON.parse(readFileSync(join(outDir, "latest.json"), "utf8")).package;
  return { pkg, outDir, pkgOutPath, pkgHistoryPath, state, version, build };
}

export function cmdPublishHot(opts, appDir = APP_DIR) {
  const { pkg, outDir, pkgOutPath, pkgHistoryPath, state, version, build } = buildHotManifest(opts, appDir);
  opts.checkPackage?.(pkg);
  state.lastBuild = Math.max(state.lastBuild, build);
  if (opts.archive !== false) {
    copyFileSync(pkgOutPath, pkgHistoryPath);
    state.packages = [
      ...state.packages.filter((item) => item.build !== build),
      { version, build, file: pkgHistoryPath, createdAt: Date.now() },
    ].sort((a, b) => a.build - b.build);
  }
  writeFeedState(opts.feedDir, state);

  printManifestSummary(outDir);
  if (opts.serve) {
    cmdServe({ ...opts, outDir });
  }
}

function cmdPublishShell(opts) {
  const config = readConfig();
  const keys = requireKeys(opts.keysDir, opts.includePackage);
  const state = readFeedState(opts.feedDir);
  const version = opts.version || String(config.version || "0.1.0");
  const build = opts.build || Math.max(Number(config.build || 1), state.lastBuild) + 1;
  const outDir = opts.outDir || join(opts.feedDir, "current");
  const historyShellsDir = join(opts.feedDir, "history", "shells", `v${version}-b${build}`);
  const historyPkgsDir = join(opts.feedDir, "history", "packages");
  const tmpDir = join(opts.feedDir, ".tmp");
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  mkdirSync(historyShellsDir, { recursive: true });
  mkdirSync(historyPkgsDir, { recursive: true });

  let sourceArchivesDir = opts.archivesDir;
  if (!sourceArchivesDir) {
    const distDir = join(APP_DIR, "dist");
    const pkgArgs = [join(APP_DIR, "scripts", "package.mjs"), "--version", version, "--build", String(build), "--out", distDir];
    if (opts.skipInstaller) pkgArgs.push("--skip-installer");
    run(process.execPath, pkgArgs, { cwd: APP_DIR });
    sourceArchivesDir = distDir;
  }

  const archives = collectCanonicalArchives(sourceArchivesDir, outDir);
  if (archives.length === 0) {
    throw new Error(`在 ${sourceArchivesDir} 未找到可用的平台归档包（*.zip / *.tar.gz）`);
  }
  for (const item of archives) {
    copyFileSync(item.path, join(historyShellsDir, item.canonicalName));
  }

  const prevArchivePaths = [];
  const prevDirs = [];
  if (opts.previousDir && existsSync(opts.previousDir)) {
    prevDirs.push(opts.previousDir);
  } else {
    const recentShells = state.shells
      .filter((s) => s.version !== version && s.dir && existsSync(s.dir))
      .slice(-2);
    for (const s of recentShells) prevDirs.push(s.dir);
  }
  const prevStageDir = join(tmpDir, "prev-shells");
  rmSync(prevStageDir, { recursive: true, force: true });
  for (let idx = 0; idx < prevDirs.length; idx++) {
    const collected = collectCanonicalArchives(prevDirs[idx], join(prevStageDir, String(idx)));
    for (const item of collected) prevArchivePaths.push(item.path);
  }

  let pkgOutPath = "";
  let pkgHistoryPath = "";
  if (opts.includePackage) {
    const pkgFileName = packageFileName(config, version, build);
    pkgOutPath = join(outDir, pkgFileName);
    pkgHistoryPath = join(historyPkgsDir, pkgFileName);
    run(
      NSH_BIN,
      [
        "publish",
        "--key",
        keys.releaseSecret,
        "--cert",
        keys.releaseCert,
        "--app-version",
        version,
        "--build",
        String(build),
        "-o",
        pkgOutPath,
        ".",
      ],
      { cwd: APP_DIR },
    );
    copyFileSync(pkgOutPath, pkgHistoryPath);
  }

  const notesFile = materializeNotesFile(
    opts.notes,
    tmpDir,
    `PiDeck NSH v${version} (build ${build})`,
  );

  const manifestArgs = ["update-manifest", "--key", keys.manifestSecret, "--notes", notesFile, "-o", outDir];
  if (opts.baseUrl) manifestArgs.push("--base-url", opts.baseUrl);
  if (pkgOutPath) {
    manifestArgs.push("--package", pkgOutPath);
    const prevPkgs = [
      ...opts.previousPackages,
      ...state.packages
        .filter((item) => item.build < build && item.file && existsSync(item.file))
        .slice(-3)
        .map((item) => item.file),
    ];
    for (const prev of new Set(prevPkgs.map((p) => resolve(p)))) {
      if (existsSync(prev) && prev !== resolve(pkgOutPath) && prev !== resolve(pkgHistoryPath)) {
        manifestArgs.push("--previous-package", prev);
      }
    }
  }
  for (const prevArchive of prevArchivePaths) {
    manifestArgs.push("--previous", prevArchive);
  }
  for (const archive of archives) {
    manifestArgs.push(archive.path);
  }

  run(NSH_BIN, manifestArgs, { cwd: APP_DIR });

  state.lastBuild = Math.max(state.lastBuild, build);
  if (pkgHistoryPath) {
    state.packages = [
      ...state.packages.filter((item) => item.build !== build),
      { version, build, file: pkgHistoryPath, createdAt: Date.now() },
    ].sort((a, b) => a.build - b.build);
  }
  state.shells = [
    ...state.shells.filter((item) => item.version !== version || item.build !== build),
    { version, build, dir: historyShellsDir, platforms: archives.map((a) => a.platform), createdAt: Date.now() },
  ];
  writeFeedState(opts.feedDir, state);

  printManifestSummary(outDir);
  if (opts.serve) {
    cmdServe({ ...opts, outDir });
  }
}

function contentTypeFor(filePath) {
  switch (extname(filePath).toLowerCase()) {
    case ".json":
      return "application/json; charset=utf-8";
    case ".sig":
    case ".md":
    case ".txt":
      return "text/plain; charset=utf-8";
    case ".zip":
      return "application/zip";
    case ".gz":
      return "application/gzip";
    default:
      return "application/octet-stream";
  }
}

export function cmdServe(opts) {
  const serveDir = opts.outDir || join(opts.feedDir, "current");
  mkdirSync(serveDir, { recursive: true });
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${opts.host}:${opts.port}`);
    const rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, "");
    const target = resolve(serveDir, rel || "latest.json");
    if (!target.startsWith(resolve(serveDir))) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      console.log(`[feed] 404 ${req.method} ${reqUrl.pathname}`);
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const stat = statSync(target);
    const total = stat.size;
    const headers = {
      "Content-Type": contentTypeFor(target),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    };

    const range = req.headers.range;
    if (range) {
      const m = range.match(/^bytes=(\d*)-(\d*)$/);
      if (!m) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      const start = m[1] ? Number.parseInt(m[1], 10) : 0;
      const end = m[2] ? Math.min(total - 1, Number.parseInt(m[2], 10)) : total - 1;
      if (start >= total || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      const len = end - start + 1;
      console.log(`[feed] 206 ${req.method} ${reqUrl.pathname} (${formatBytes(len)} / ${formatBytes(total)})`);
      res.writeHead(206, {
        ...headers,
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Content-Length": String(len),
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      createReadStream(target, { start, end }).pipe(res);
      return;
    }

    console.log(`[feed] 200 ${req.method} ${reqUrl.pathname} (${formatBytes(total)})`);
    res.writeHead(200, { ...headers, "Content-Length": String(total) });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(target).pipe(res);
  });

  server.listen(opts.port, opts.host, () => {
    const feedUrl = `http://${opts.host}:${opts.port}/latest.json`;
    console.log(`\n本地 NSH 更新源已启动：${feedUrl}`);
    console.log(`托管目录：${serveDir}`);
    console.log("在打包好的 PiDeck → 设置 → 软件更新 → 自定义更新源 填入上述地址即可实测热更新。按 Ctrl+C 停止。\n");
  });
  return server;
}

function cmdStatus(opts) {
  const config = readConfig();
  const keys = keyPaths(opts.keysDir);
  const state = readFeedState(opts.feedDir);
  const currentDir = opts.outDir || join(opts.feedDir, "current");
  console.log(`应用：${config.name} (${config.id}) v${config.version} build ${config.build}`);
  console.log(`nsh.json updater 已配置：${config.updater?.publicKey ? "是" : "否"}`);
  console.log(`本地签名密钥：${existsSync(keys.manifestSecret) && existsSync(keys.releaseCert) ? `就绪 (${opts.keysDir})` : "未初始化"}`);
  console.log(`已记录历史热更包：${state.packages.length} 个（最高 build ${state.lastBuild}）`);
  console.log(`已记录历史外壳包：${state.shells.length} 个`);
  if (existsSync(join(currentDir, "latest.json"))) {
    printManifestSummary(currentDir);
  } else {
    console.log(`当前发布源目录（${currentDir}）尚未生成 latest.json`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  switch (opts.command) {
    case "init-keys":
      cmdInitKeys(opts);
      break;
    case "package-base":
      cmdPackageBase(opts);
      break;
    case "publish-hot":
      cmdPublishHot(opts);
      break;
    case "publish-shell":
      cmdPublishShell(opts);
      break;
    case "serve":
      cmdServe(opts);
      break;
    case "status":
      cmdStatus(opts);
      break;
    case "help":
    default:
      console.log(USAGE);
      break;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`\n[updater] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
