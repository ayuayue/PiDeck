/**
 * 本地文件链接解析、Markdown 内路径自动链接化与图片提取。
 * 纯函数模块，不依赖宿主运行时，便于直接单测。
 */

export const PIDECK_FILE_SCHEME = "pideck-file://";

export interface ParsedFileLink {
  /** 原始输入链接（已去除 pideck-file:// 包装）。 */
  raw: string;
  /** 清理行号/锚点后的路径（可能是绝对路径或相对路径）。 */
  path: string;
  /** 结合当前项目根目录解析出的绝对路径（若无 projectRoot 则等于 path）。 */
  absolutePath: string;
  /** 若位于当前项目内，返回以 `/` 分隔的相对路径（可用于右侧文件抽屉预览）。 */
  relativePath?: string;
  /** 可选行号（1-based）。 */
  line?: number;
  /** 可选列号（1-based）。 */
  column?: number;
  /** 展示名（文件名 + 可选 :line[:col]）。 */
  displayName: string;
  /** 是否为本地图片文件扩展名。 */
  isImage: boolean;
}

export interface MarkdownImageRef {
  src: string;
  alt: string;
  title?: string;
}

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "ico",
  "avif",
]);

const KNOWN_FILE_EXTENSIONS = new Set([
  ...IMAGE_EXTENSIONS,
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "json",
  "jsonl",
  "md",
  "mdx",
  "txt",
  "rs",
  "go",
  "py",
  "rb",
  "java",
  "kt",
  "kts",
  "c",
  "cc",
  "cpp",
  "cxx",
  "h",
  "hpp",
  "cs",
  "swift",
  "php",
  "lua",
  "zig",
  "dart",
  "scala",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "bat",
  "cmd",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
  "xml",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "lock",
  "sql",
  "graphql",
  "gql",
  "proto",
  "vue",
  "svelte",
  "astro",
  "gradle",
  "properties",
  "csv",
  "tsv",
  "log",
  "pdf",
  "diff",
  "patch",
]);

const KNOWN_BARE_FILENAMES = new Set([
  "makefile",
  "dockerfile",
  "cmakelists.txt",
  "license",
  "readme",
  "gemfile",
  "podfile",
  "procfile",
  "rakefile",
  "vagrantfile",
]);

export function isExternalWebUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  return /^(?:https?:|mailto:|tel:)/i.test(trimmed);
}

export function isLocalImageSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  return !/^(?:https?:|data:|blob:|asset:)/i.test(trimmed);
}

export function isImageFilePath(path: string): boolean {
  const clean = path.split(/[?#]/)[0] ?? "";
  const dot = clean.lastIndexOf(".");
  if (dot < 0 || dot === clean.length - 1) return false;
  return IMAGE_EXTENSIONS.has(clean.slice(dot + 1).toLowerCase());
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function encodePideckFileUrl(target: string): string {
  return `${PIDECK_FILE_SCHEME}${encodeURIComponent(target)}`;
}

export function decodePideckFileUrl(url: string): string | null {
  if (!url.startsWith(PIDECK_FILE_SCHEME)) return null;
  return safeDecodeURIComponent(url.slice(PIDECK_FILE_SCHEME.length));
}

function isWindowsDrivePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path);
}

function isUncPath(path: string): boolean {
  return /^\\\\[^\\]+\\[^\\]+/.test(path);
}

function isAbsolutePath(path: string): boolean {
  return isWindowsDrivePath(path) || isUncPath(path) || path.startsWith("/");
}

function parseLineHash(hash: string): { line?: number; column?: number } {
  const clean = hash.replace(/^#/, "").trim();
  if (!clean) return {};
  // #L12, #L12C4, #L12-L20, #L12-20, #12
  const match = clean.match(/^L?(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i);
  if (!match) return {};
  const line = Number.parseInt(match[1], 10);
  const column = match[2] ? Number.parseInt(match[2], 10) : undefined;
  return {
    line: Number.isFinite(line) && line > 0 ? line : undefined,
    column: column && Number.isFinite(column) && column > 0 ? column : undefined,
  };
}

function stripLineColSuffix(path: string): { path: string; line?: number; column?: number } {
  // 跳过开头的 Windows 盘符 `C:`
  const prefixLen = /^[A-Za-z]:/.test(path) ? 2 : 0;
  const rest = path.slice(prefixLen);
  const match = rest.match(/^(.*?):(\d+)(?::(\d+))?(?:-\d+(?::\d+)?)?$/);
  if (!match || !match[1]) return { path };
  const line = Number.parseInt(match[2], 10);
  const column = match[3] ? Number.parseInt(match[3], 10) : undefined;
  return {
    path: path.slice(0, prefixLen) + match[1],
    line: Number.isFinite(line) && line > 0 ? line : undefined,
    column: column && Number.isFinite(column) && column > 0 ? column : undefined,
  };
}

function normalizePosixSegments(segments: string[], absolute: boolean): string {
  const stack: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!absolute) {
        stack.push("..");
      }
      continue;
    }
    stack.push(seg);
  }
  return (absolute ? "/" : "") + stack.join("/");
}

function normalizePathWithSep(rawPath: string, preferBackslash: boolean): string {
  if (isUncPath(rawPath)) {
    const parts = rawPath.replace(/^\\\\/, "").split(/[\\/]+/);
    const host = parts.shift() ?? "";
    const share = parts.shift() ?? "";
    const rest = normalizePosixSegments(parts, false);
    const sep = preferBackslash ? "\\" : "/";
    return `\\\\${host}${sep}${share}${rest ? sep + rest.replace(/\//g, sep) : ""}`;
  }
  if (isWindowsDrivePath(rawPath)) {
    const drive = rawPath.slice(0, 2);
    const rest = rawPath.slice(2).split(/[\\/]+/);
    const normalized = normalizePosixSegments(rest, true).replace(/^\//, "");
    const sep = preferBackslash ? "\\" : "/";
    return `${drive}${sep}${normalized.replace(/\//g, sep)}`;
  }
  if (rawPath.startsWith("/")) {
    const normalized = normalizePosixSegments(rawPath.split(/[\\/]+/), true);
    return normalized;
  }
  const normalized = normalizePosixSegments(rawPath.split(/[\\/]+/), false);
  return preferBackslash ? normalized.replace(/\//g, "\\") : normalized;
}

function computeRelativeToRoot(absPath: string, projectRoot: string): string | undefined {
  const normRoot = normalizePathWithSep(projectRoot, false).replace(/\/+$/, "");
  const normAbs = normalizePathWithSep(absPath, false);
  const windowsCase = isWindowsDrivePath(normRoot) || isUncPath(normRoot);
  const rootCmp = windowsCase ? normRoot.toLowerCase() : normRoot;
  const absCmp = windowsCase ? normAbs.toLowerCase() : normAbs;
  if (absCmp === rootCmp) return "";
  if (absCmp.startsWith(`${rootCmp}/`)) {
    return normAbs.slice(normRoot.length + 1);
  }
  return undefined;
}

function fileBasename(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function parseFileUrlToPath(fileUrl: string): string {
  // file:///C:/Users/... or file://localhost/Users/... or file:///Users/...
  let rest = fileUrl.replace(/^file:\/\//i, "");
  if (rest.toLowerCase().startsWith("localhost/")) {
    rest = rest.slice("localhost".length);
  }
  const decoded = safeDecodeURIComponent(rest);
  // /C:/foo -> C:/foo
  if (/^\/[A-Za-z]:[\\/]/.test(decoded)) {
    return decoded.slice(1);
  }
  // UNC file://server/share/path -> \\server\share\path
  if (!decoded.startsWith("/") && !isWindowsDrivePath(decoded) && decoded.includes("/")) {
    return `\\\\${decoded.replace(/\//g, "\\")}`;
  }
  return decoded;
}

/**
 * 解析消息中的链接是否为本地文件路径（支持 `pideck-file://`、`file://`、绝对路径、项目相对路径，以及 `:line[:col]` / `#Lline`）。
 * 对 `http(s)://`、`mailto:`、`#anchor`、`data:`、`javascript:` 等返回 `null`。
 */
export function parseFileLinkTarget(rawUrl: string, projectRoot?: string | null): ParsedFileLink | null {
  const initial = rawUrl.trim();
  if (!initial || initial.startsWith("#")) return null;

  const unwrapped = decodePideckFileUrl(initial) ?? initial;
  const trimmed = unwrapped.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (/^(?:https?:|mailto:|tel:|data:|javascript:|blob:)/i.test(trimmed)) return null;

  let working = trimmed;
  let line: number | undefined;
  let column: number | undefined;

  const hashIndex = working.indexOf("#");
  if (hashIndex >= 0) {
    const parsedHash = parseLineHash(working.slice(hashIndex));
    if (parsedHash.line !== undefined) {
      line = parsedHash.line;
      column = parsedHash.column;
    }
    working = working.slice(0, hashIndex);
  }

  // 去掉 query（如 ?raw=1），但保留 Windows 路径本身
  const queryIndex = working.indexOf("?");
  if (queryIndex >= 0) {
    working = working.slice(0, queryIndex);
  }

  if (/^file:\/\//i.test(working)) {
    working = parseFileUrlToPath(working);
  } else {
    working = safeDecodeURIComponent(working);
  }

  // 再解析 `:line[:col]` 后缀
  const stripped = stripLineColSuffix(working);
  working = stripped.path.trim();
  if (line === undefined && stripped.line !== undefined) {
    line = stripped.line;
    column = stripped.column;
  }

  if (!working) return null;
  // 排除未知协议（如 foo://bar），但保留 Windows 盘符 C:\ 或 C:/
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(working)) return null;

  const root = projectRoot?.trim() || "";
  const preferBackslash = root ? root.includes("\\") : working.includes("\\");

  let absolutePath: string;
  let relativePath: string | undefined;

  if (isAbsolutePath(working)) {
    absolutePath = normalizePathWithSep(working, preferBackslash);
    if (root) {
      const rel = computeRelativeToRoot(absolutePath, root);
      if (rel) relativePath = rel;
    }
  } else if (root) {
    const joined = `${root.replace(/[\\/]+$/, "")}/${working.replace(/^[\\/]+/, "")}`;
    absolutePath = normalizePathWithSep(joined, preferBackslash);
    const rel = computeRelativeToRoot(absolutePath, root);
    if (rel) relativePath = rel;
  } else {
    absolutePath = normalizePathWithSep(working, preferBackslash);
    const cleanRel = working.replace(/^\.\//, "").replace(/\\/g, "/");
    if (cleanRel && !cleanRel.startsWith("../")) relativePath = cleanRel;
  }

  const base = fileBasename(absolutePath);
  const displayName = line !== undefined ? `${base}:${line}${column !== undefined ? `:${column}` : ""}` : base;

  return {
    raw: trimmed,
    path: working,
    absolutePath,
    relativePath,
    line,
    column,
    displayName,
    isImage: isImageFilePath(absolutePath),
  };
}

function hasKnownFileExtension(pathWithoutLoc: string): boolean {
  const base = fileBasename(pathWithoutLoc).toLowerCase();
  if (!base) return false;
  if (KNOWN_BARE_FILENAMES.has(base)) return true;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return false;
  const ext = base.slice(dot + 1);
  return KNOWN_FILE_EXTENSIONS.has(ext);
}

/** 判断一段行内代码文本是否整体是可点击的本地文件路径。 */
export function isLikelyInlineCodeFilePath(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > 260) return false;
  if (/[\r\n\t]/.test(trimmed)) return false;
  if (/^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(trimmed)) return false;
  if (/^file:\/\//i.test(trimmed)) return true;

  // 含空格的只有绝对路径（如 C:\Program Files\... 或 /Users/...）才放行，避免把命令如 `git status` 误判
  const hasSpace = /\s/.test(trimmed);
  const strippedHash = trimmed.replace(/#L?\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i, "");
  const { path } = stripLineColSuffix(strippedHash);
  if (!path) return false;

  if (hasSpace) {
    return (isWindowsDrivePath(path) || path.startsWith("/")) && hasKnownFileExtension(path);
  }

  // 排除纯版本号 / 域名样式（例如 v1.2.3、foo.bar.baz 没有已知扩展名）
  if (!hasKnownFileExtension(path)) return false;
  // 含路径分隔符或单独已知文件名（如 README.md、App.tsx、package.json）均视为文件路径
  if (/[\\/]/.test(path)) return true;
  return /^[A-Za-z0-9_.-]+$/.test(path);
}

const PLAIN_PATH_RE =
  /(file:\/\/\/[^\s<>()[\]"'`]+|(?:[A-Za-z]:[\\/][^\s<>()[\]"'`,;!?]+|(?:\.{0,2}\/)?(?:[A-Za-z0-9_@.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]+)(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?|#L?\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)?)/g;

function trimTrailingPunctuation(token: string): { core: string; trailing: string } {
  let core = token;
  let trailing = "";
  while (core.length > 0 && /[.,;:!?)\]}，。；：！？】》」』]+$/.test(core)) {
    const last = core[core.length - 1];
    core = core.slice(0, -1);
    trailing = last + trailing;
  }
  return { core, trailing };
}

function linkifyPlainSegment(text: string): string {
  return text.replace(PLAIN_PATH_RE, (full, _group, offset: number, source: string) => {
    // 若前面紧跟 ://、@、字母数字或 /（避免误切 URL 或路径中间段），跳过
    if (offset > 0) {
      const prev = source[offset - 1];
      if (/[A-Za-z0-9_/@:]/.test(prev)) return full;
    }
    const { core, trailing } = trimTrailingPunctuation(full);
    if (!core) return full;
    if (/^file:\/\//i.test(core)) {
      return `[${core}](${encodePideckFileUrl(core)})${trailing}`;
    }
    const strippedHash = core.replace(/#L?\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i, "");
    const { path } = stripLineColSuffix(strippedHash);
    if (!hasKnownFileExtension(path)) return full;
    return `[${core}](${encodePideckFileUrl(core)})${trailing}`;
  });
}

function linkifyLine(line: string): string {
  // 按 token 扫描：保留已有 Markdown 链接/图片/尖括号自链，处理行内代码与纯文本路径
  let out = "";
  let i = 0;
  const n = line.length;

  const flushPlain = (start: number, end: number) => {
    if (end > start) {
      out += linkifyPlainSegment(line.slice(start, end));
    }
  };

  let plainStart = 0;

  while (i < n) {
    const ch = line[i];

    // 1. 行内代码 `...`
    if (ch === "`") {
      let tickCount = 1;
      while (i + tickCount < n && line[i + tickCount] === "`") tickCount++;
      const closeIdx = line.indexOf("`".repeat(tickCount), i + tickCount);
      if (closeIdx >= 0) {
        flushPlain(plainStart, i);
        const rawCodeSpan = line.slice(i, closeIdx + tickCount);
        const inner = line.slice(i + tickCount, closeIdx);
        // 若已经在 `[`...`](...)` 链接内部（粗判后方紧跟 `](`），则不二次包裹
        const afterEnd = closeIdx + tickCount;
        const alreadyLinked =
          i > 0 && line[i - 1] === "[" && line.slice(afterEnd, afterEnd + 2) === "](";
        if (!alreadyLinked && tickCount === 1 && isLikelyInlineCodeFilePath(inner)) {
          out += `[${rawCodeSpan}](${encodePideckFileUrl(inner.trim())})`;
        } else {
          out += rawCodeSpan;
        }
        i = afterEnd;
        plainStart = i;
        continue;
      }
    }

    // 2. 已有 Markdown 图片或链接：![...](...) 或 [...](...)
    if ((ch === "!" && i + 1 < n && line[i + 1] === "[") || ch === "[") {
      const startBracket = ch === "!" ? i + 1 : i;
      const closeBracket = line.indexOf("]", startBracket + 1);
      if (closeBracket > startBracket && closeBracket + 1 < n && line[closeBracket + 1] === "(") {
        let depth = 0;
        let closeParen = -1;
        for (let j = closeBracket + 1; j < n; j++) {
          if (line[j] === "(") depth++;
          else if (line[j] === ")") {
            depth--;
            if (depth === 0) {
              closeParen = j;
              break;
            }
          }
        }
        if (closeParen > closeBracket + 1) {
          flushPlain(plainStart, i);
          out += line.slice(i, closeParen + 1);
          i = closeParen + 1;
          plainStart = i;
          continue;
        }
      }
    }

    // 3. 尖括号自动链接 <https://...> / <file://...>
    if (ch === "<") {
      const closeAngle = line.indexOf(">", i + 1);
      if (closeAngle > i + 1) {
        const inner = line.slice(i + 1, closeAngle);
        if (/^(?:https?|file|mailto):/i.test(inner) && !/\s/.test(inner)) {
          flushPlain(plainStart, i);
          if (/^file:\/\//i.test(inner)) {
            out += `[${inner}](${encodePideckFileUrl(inner)})`;
          } else {
            out += line.slice(i, closeAngle + 1);
          }
          i = closeAngle + 1;
          plainStart = i;
          continue;
        }
      }
    }

    i++;
  }

  flushPlain(plainStart, n);
  return out;
}

/**
 * 将 Markdown 中可识别的本地文件路径（含行内代码路径与 `file://` 链接）转为可点击的 `pideck-file://` 链接。
 * 跳过围栏代码块、已有 Markdown 链接与图片语法。
 */
export function linkifyLocalFilePaths(markdown: string): string {
  if (!markdown) return markdown;
  const lines = markdown.split("\n");
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^\s*$/.test(line.slice(fenceMatch[0].length))) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }
    if (inFence) continue;
    lines[idx] = linkifyLine(line);
  }

  return lines.join("\n");
}

/** 从 Markdown 文本中提取所有图片引用（跳过围栏代码块），用于灯箱多图切换。 */
export function extractMarkdownImages(markdown: string): MarkdownImageRef[] {
  if (!markdown) return [];
  const results: MarkdownImageRef[] = [];
  const lines = markdown.split("\n");
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  const imgRe = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g;

  for (const line of lines) {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^\s*$/.test(line.slice(fenceMatch[0].length))) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }
    if (inFence) continue;
    let match: RegExpExecArray | null;
    imgRe.lastIndex = 0;
    while ((match = imgRe.exec(line)) !== null) {
      const src = match[2].replace(/^<|>$/g, "").trim();
      if (!src) continue;
      results.push({
        alt: match[1] ?? "",
        src,
        title: match[3] || undefined,
      });
    }
  }

  return results;
}
