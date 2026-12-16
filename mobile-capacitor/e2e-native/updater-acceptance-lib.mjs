/**
 * Pure-ish configuration helpers for updater-acceptance.mjs.
 *
 * The acceptance script needs three things that are easy to get wrong and expensive to
 * discover on a real emulator: its CLI surface, the temporary test versions it derives
 * from the project, and byte-exact restoration of the files it temporarily rewrites.
 * Keeping them here makes them testable under `node --test` without a device.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_SIGNATURE = 0x04034b50;
/** Refuse to inflate a hostile/absurd member instead of exhausting memory. */
const ZIP_MAX_ENTRY_BYTES = 256 * 1024 * 1024;

/**
 * Read every member of a zip/apk without any native tooling, so the acceptance run can prove a
 * build carries no test CA or local host after the build instead of trusting its inputs.
 * Method 0 (stored) and 8 (deflated) cover APK contents; anything else is reported as skipped
 * rather than silently ignored.
 */
export function readZipEntries(path) {
  const buffer = readFileSync(path);
  if (buffer.length < 22) throw new Error(`${path} is too small to be a zip archive`);

  let eocd = -1;
  const lowest = Math.max(0, buffer.length - 0xffff - 22);
  for (let i = buffer.length - 22; i >= lowest; i -= 1) {
    if (buffer.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(`${path} has no end-of-central-directory record`);

  const count = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) {
    throw new Error(`${path} uses zip64, which this scanner does not read`);
  }
  if (directoryOffset + directorySize > buffer.length) {
    throw new Error(`${path} has a central directory outside the file`);
  }

  const entries = [];
  let offset = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== ZIP_CENTRAL_SIGNATURE) {
      throw new Error(`${path} has a malformed central directory entry ${index}`);
    }
    const method = buffer.readUInt16LE(offset + 10);
    let compressedSize = buffer.readUInt32LE(offset + 20);
    let uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error(`${path} member ${name} uses zip64, which this scanner does not read`);
    }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== ZIP_LOCAL_SIGNATURE) {
      throw new Error(`${path} member ${name} has no local header`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > buffer.length) {
      throw new Error(`${path} member ${name} points outside the file`);
    }
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);

    let content = null;
    let skipped = null;
    if (method === 0) {
      content = raw;
      compressedSize = raw.length;
      uncompressedSize = raw.length;
    } else if (method === 8) {
      if (uncompressedSize > ZIP_MAX_ENTRY_BYTES) {
        skipped = `uncompressed ${uncompressedSize} bytes exceeds the scan limit`;
      } else {
        try {
          content = inflateRawSync(raw, { maxOutputLength: ZIP_MAX_ENTRY_BYTES });
          uncompressedSize = content.length;
        } catch (error) {
          skipped = `inflate failed: ${error.message}`;
        }
      }
    } else {
      skipped = `unsupported compression method ${method}`;
    }
    entries.push({ name, method, compressedSize, uncompressedSize, content, skipped });
  }
  return entries;
}

/**
 * Search every readable member for literals that must (or must not) appear in a build.
 * Returns bounded hits so a match in a huge dex still produces a small report.
 */
export function scanApkForNeedles(path, needles) {
  const probes = (needles ?? []).map(({ label, value }) => {
    const probe = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ""), "utf8");
    if (!label || probe.length === 0) throw new Error("scanApkForNeedles needs a label and a value per needle");
    return { label, bytes: probe };
  });
  const entries = readZipEntries(path);
  const hits = [];
  const skipped = [];
  for (const entry of entries) {
    // Central-directory names are plain text in every APK, so a resource such as
    // `res/raw/pideck_local_https_ca.pem` is visible even when its bytes are compressed.
    for (const probe of probes) {
      if (entry.name.includes(probe.bytes.toString("utf8"))) {
        hits.push({ entry: entry.name, label: probe.label, where: "name", offset: 0 });
      }
    }
    if (!entry.content) {
      skipped.push({ entry: entry.name, reason: entry.skipped });
      continue;
    }
    for (const probe of probes) {
      let from = 0;
      for (let seen = 0; seen < 5; seen += 1) {
        const at = entry.content.indexOf(probe.bytes, from);
        if (at < 0) break;
        hits.push({ entry: entry.name, label: probe.label, where: "content", offset: at });
        from = at + 1;
      }
    }
  }
  return { entries: entries.length, hits, skipped };
}

export function treeManifest(root) {
  const lines = [];
  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const path = join(dir, entry.name);
      const rel = relative(root, path).split(sep).join("/");
      if (entry.isDirectory()) {
        lines.push(`${rel}/`);
        walk(path);
      } else {
        lines.push(`${rel}:${sha256File(path)}`);
      }
    }
  };
  walk(root);
  return lines.join("\n");
}

function copyTree(source, target) {
  const stat = lstatSync(source);
  if (stat.isDirectory()) {
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      copyTree(join(source, entry.name), join(target, entry.name));
    }
    return;
  }
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
}

export function hashPath(path) {
  if (!existsSync(path)) return { kind: "missing" };
  const stat = lstatSync(path);
  if (stat.isDirectory()) return { kind: "directory", manifest: treeManifest(path) };
  return { kind: "file", sha256: sha256File(path) };
}

/**
 * Captures files and directories by exact bytes before the acceptance run rewrites them.
 * restore() removes anything the run created at those paths and writes the original bytes
 * back, verifying both the backup and the restored copy.
 */
export class PathSnapshot {
  constructor(backupRoot) {
    this.backupRoot = resolve(backupRoot);
    this.entries = [];
  }

  add(key, path) {
    this.entries.push({ key, path: resolve(path) });
    return this;
  }

  capture() {
    mkdirSync(this.backupRoot, { recursive: true });
    this.entries = this.entries.map(({ key, path }) => this.#captureOne(key, path));
    return this;
  }

  #captureOne(key, path) {
    const backupPath = join(this.backupRoot, key);
    rmSync(backupPath, { recursive: true, force: true });
    if (!existsSync(path)) return { key, path, backupPath, kind: "missing" };
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      copyTree(path, backupPath);
      const manifest = treeManifest(path);
      if (treeManifest(backupPath) !== manifest) {
        throw new Error(`snapshot of ${path} did not copy every byte`);
      }
      return { key, path, backupPath, kind: "directory", manifest };
    }
    mkdirSync(dirname(backupPath), { recursive: true });
    copyFileSync(path, backupPath);
    const sha256 = sha256File(path);
    if (sha256File(backupPath) !== sha256) {
      throw new Error(`snapshot of ${path} changed while copying`);
    }
    return { key, path, backupPath, kind: "file", sha256 };
  }

  restore() {
    const results = [];
    for (const entry of this.entries) {
      const { key, path, backupPath, kind } = entry;
      rmSync(path, { recursive: true, force: true });
      if (kind === "missing") {
        if (existsSync(path)) throw new Error(`could not remove ${path} created by the run`);
        results.push({ ...entry, restored: "absent" });
        continue;
      }
      if (kind === "directory") {
        if (treeManifest(backupPath) !== entry.manifest) {
          throw new Error(`backup of ${path} was modified; refusing a partial restore`);
        }
        copyTree(backupPath, path);
        const manifest = treeManifest(path);
        if (manifest !== entry.manifest) {
          throw new Error(`restore of ${path} did not converge`);
        }
        results.push({ ...entry, restored: "identical" });
        continue;
      }
      if (sha256File(backupPath) !== entry.sha256) {
        throw new Error(`backup of ${path} was modified; refusing a partial restore`);
      }
      mkdirSync(dirname(path), { recursive: true });
      copyFileSync(backupPath, path);
      if (sha256File(path) !== entry.sha256) {
        throw new Error(`restore of ${path} did not converge`);
      }
      results.push({ ...entry, restored: "identical" });
    }
    return results;
  }
}

// --------------------------------------------------------------------------- CLI

export function parseArgs(argv) {
  const parsed = {
    keepInstalled: false,
    noBuild: false,
    allowPhysical: false,
    keepTunnel: false,
    // The default update source is this machine's own HTTPS listener. Reaching a public
    // tunnel is opt-in: an account-less quick tunnel answers HTTP 429 often enough that a
    // fallback must never be automatic.
    localHttps: true,
    quickTunnel: false,
    serial: null,
    workspace: null,
    adb: null,
    targetApk: null,
    baselineApk: null,
    deliveryApk: null,
    tunnelUrl: null,
    feedUrl: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${arg} needs a value`);
      const value = argv[i];
      if (value.startsWith("--")) throw new Error(`${arg} needs a value`);
      return value;
    };
    switch (arg) {
      case "--keep-installed":
        parsed.keepInstalled = true;
        break;
      case "--no-build":
        parsed.noBuild = true;
        break;
      case "--allow-physical":
        parsed.allowPhysical = true;
        break;
      case "--keep-tunnel":
        parsed.keepTunnel = true;
        break;
      case "--local-https":
        parsed.localHttps = true;
        parsed.quickTunnel = false;
        break;
      case "--quick-tunnel":
        parsed.localHttps = false;
        parsed.quickTunnel = true;
        break;
      case "--serial":
        parsed.serial = next();
        break;
      case "--workspace":
        parsed.workspace = next();
        break;
      case "--adb":
        parsed.adb = next();
        break;
      case "--target-apk":
        parsed.targetApk = resolve(next());
        break;
      case "--baseline-apk":
        parsed.baselineApk = resolve(next());
        break;
      case "--delivery-apk":
        parsed.deliveryApk = resolve(next());
        break;
      case "--tunnel-url":
        parsed.tunnelUrl = next().replace(/\/$/, "");
        break;
      case "--feed-url":
        parsed.feedUrl = next();
        break;
      case "--help":
      case "-h":
        parsed.help = true;
        break;
      default:
        throw new Error(`Unknown option ${arg}`);
    }
  }
  return parsed;
}

// --------------------------------------------------------------------------- versions

/** Read the single versionCode/versionName pair Gradle actually ships. */
export function readGradleVersions(text) {
  const code = /(?:^|\n)\s*versionCode\s+(\d+)\s*(?:\n|$)/.exec(text);
  const name = /(?:^|\n)\s*versionName\s+"([^"]+)"\s*(?:\n|$)/.exec(text);
  if (!code || !name) {
    throw new Error("build.gradle has no plain versionCode N / versionName \"X.Y.Z\" pair");
  }
  return { versionCode: Number(code[1]), versionName: name[1].trim() };
}

/**
 * Derive two strictly increasing, non-production versions from the project version.
 * Only the patch component moves: 1.0.8 (9) -> 1.0.9 (10) -> 1.0.10 (11).
 */
export function deriveTestVersions({ versionCode, versionName }) {
  if (!Number.isInteger(versionCode) || versionCode < 1) {
    throw new Error(`versionCode must be a positive integer, got ${versionCode}`);
  }
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(versionName).trim());
  if (!match) {
    throw new Error(`versionName must be plain major.minor.patch, got ${versionName}`);
  }
  const [, major, minor, patch] = match.map(Number);
  const baseline = { versionCode: versionCode + 1, versionName: `${major}.${minor}.${patch + 1}` };
  const target = { versionCode: versionCode + 2, versionName: `${major}.${minor}.${patch + 2}` };
  if (!(versionCode < baseline.versionCode && baseline.versionCode < target.versionCode)) {
    throw new Error("derived test versionCodes are not strictly increasing");
  }
  return {
    project: { versionCode, versionName: `${major}.${minor}.${patch}` },
    baseline,
    target,
    production: false,
  };
}

export function deliveryApkFor({ repo, versionName }) {
  return join(repo, ".alma", "mobile-delivery", `PiDeck-Mobile-${versionName}-debug.apk`);
}

export function resolveDelivery({ repo, versionName, override }) {
  const auto = deliveryApkFor({ repo, versionName });
  return override
    ? { path: resolve(override), auto, overridden: resolve(override) !== resolve(auto) }
    : { path: auto, auto, overridden: false };
}

/** Reasons an APK cannot stand in for the project's delivery build; empty means it can. */
export function deliveryMismatch({ apk, project, packageName }) {
  const problems = [];
  if (!apk) return ["delivery APK could not be inspected"];
  if (apk.packageName !== packageName) {
    problems.push(`package ${apk.packageName} != ${packageName}`);
  }
  if (apk.versionCode !== project.versionCode) {
    problems.push(`versionCode ${apk.versionCode} != project ${project.versionCode}`);
  }
  if (apk.versionName !== project.versionName) {
    problems.push(`versionName ${apk.versionName} != project ${project.versionName}`);
  }
  if (!apk.sha256) problems.push("APK has no SHA-256");
  return problems;
}
