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
  ".env",
  ".gitignore",
]);

export function isExternalWebUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  return /^(?:https?:|mailto:|tel:)/i.test(trimmed);
}

export function isLocalImageSrc(src: string): boolean {
  return parseFileLinkTarget(src) !== null;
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

/** Markdown 裸目的地以右括号结尾；encodeURIComponent 本身不转义括号。 */
function escapeDestination(value: string): string {
  return value.replace(/\(/g, "%28").replace(/\)/g, "%29");
}

export function encodePideckFileUrl(target: string): string {
  if (target.startsWith(PIDECK_FILE_SCHEME)) return escapeDestination(target);
  return PIDECK_FILE_SCHEME + escapeDestination(encodeURIComponent(target));
}

export function decodePideckFileUrl(url: string): string | null {
  if (!url.startsWith(PIDECK_FILE_SCHEME)) return null;
  return safeDecodeURIComponent(url.slice(PIDECK_FILE_SCHEME.length));
}

function isWindowsDrivePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path);
}

function isUncPath(path: string): boolean {
  return /^\\\\[^\\/]+[\\/][^\\/]+/.test(path);
}

function isAbsolutePath(path: string): boolean {
  return isWindowsDrivePath(path) || isUncPath(path) || path.startsWith("/");
}

function isHomePath(path: string): boolean {
  return path === "~" || /^~[\\/]/.test(path);
}

function stripAtReferencePrefix(value: string): string {
  if (!value.startsWith("@") || value.startsWith("@@")) return value;
  const rest = value.slice(1).trim();
  if (!rest) return value;
  if (rest.startsWith('"') && rest.endsWith('"') && rest.length >= 2) {
    return rest.slice(1, -1).trim();
  }
  return rest;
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
  const colonMatch = rest.match(/^(.*?):(\d+)(?::(\d+))?(?:-\d+(?::\d+)?)?$/);
  if (colonMatch && colonMatch[1]) {
    const line = Number.parseInt(colonMatch[2], 10);
    const column = colonMatch[3] ? Number.parseInt(colonMatch[3], 10) : undefined;
    return {
      path: path.slice(0, prefixLen) + colonMatch[1],
      line: Number.isFinite(line) && line > 0 ? line : undefined,
      column: column && Number.isFinite(column) && column > 0 ? column : undefined,
    };
  }
  // 兼容编译器 / 堆栈常见 `src/main.ts(42,8)`、`src/main.ts(42:8)`、`src/main.ts(42)` 格式；
  // 要求括号紧跟在文件扩展名之后，避免误伤 `文件 (1).ts` 等带括号文件名。
  const parenMatch = rest.match(/^(.*?\.[A-Za-z0-9_]+)\((\d+)(?:[,:](\d+))?\)$/);
  if (parenMatch && parenMatch[1]) {
    const line = Number.parseInt(parenMatch[2], 10);
    const column = parenMatch[3] ? Number.parseInt(parenMatch[3], 10) : undefined;
    return {
      path: path.slice(0, prefixLen) + parenMatch[1],
      line: Number.isFinite(line) && line > 0 ? line : undefined,
      column: column && Number.isFinite(column) && column > 0 ? column : undefined,
    };
  }
  return { path };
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
    const rest = normalizePosixSegments(parts, true).slice(1);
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

const FILE_URL = /^file:\/\//i;
const SCHEME = /^[a-z][a-z\d+.-]*:/i;

/** file URL 的主机只在此处转 UNC；普通 /C:/ 也可能来自 Markdown 渲染器。 */
function decodeFilePath(raw: string): string {
  const local = raw.replace(/^file:\/\/(?:localhost(?=\/))?/i, "");
  const path = safeDecodeURIComponent(local).replace(/^\/(?=[A-Za-z]:[\\/])/, "");
  if (FILE_URL.test(raw) && !isAbsolutePath(path) && path.includes("/") && !SCHEME.test(path)) {
    return `\\\\${path.replace(/\//g, "\\")}`;
  }
  return path;
}

/**
 * 解析消息中的链接是否为本地文件路径（支持 `pideck-file://`、`file://`、绝对路径、项目相对路径，以及 `:line[:col]` / `#Lline`）。
 * 对 `http(s)://`、`mailto:`、`#anchor`、`data:`、`javascript:` 等返回 `null`。
 */
export function parseFileLinkTarget(rawUrl: string, projectRoot?: string | null): ParsedFileLink | null {
  const initial = rawUrl.trim();
  if (!initial || initial.startsWith("#")) return null;

  const unwrapped = decodePideckFileUrl(initial) ?? initial;
  const trimmed = stripAtReferencePrefix(unwrapped.trim().replace(/^<(.+)>$/, "$1"));
  if (!trimmed || trimmed.startsWith("#") || /[\x00-\x1f]/.test(trimmed)) return null;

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

  working = decodeFilePath(working);
  if (/[\x00-\x1f]/.test(working) || working.startsWith("//")) return null;
  // javascript:1 等不能先被剥掉数字后缀而变成普通文件名。
  if (/^(?:https?|mailto|tel|data|javascript|vbscript|blob|asset|file):/i.test(working)) return null;

  // 再解析 `:line[:col]` 后缀
  const stripped = stripLineColSuffix(working);
  working = stripped.path.trim();
  if (line === undefined && stripped.line !== undefined) {
    line = stripped.line;
    column = stripped.column;
  }

  if (!working || working.startsWith("#")) return null;
  // 解码后再判协议，不能把自定义协议或编码过的 javascript: 当作项目相对路径。
  if (SCHEME.test(working) && (!isWindowsDrivePath(working) || working.startsWith("://", 1))) return null;

  const root = projectRoot?.trim() || "";
  const preferBackslash = isUncPath(working) || (root ? root.includes("\\") : working.includes("\\"));

  let absolutePath: string;
  let relativePath: string | undefined;

  if (isHomePath(working)) {
    absolutePath = working;
  } else if (isAbsolutePath(working)) {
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
    const cleanRel = absolutePath.replace(/\\/g, "/");
    if (cleanRel && cleanRel !== ".." && !cleanRel.startsWith("../")) relativePath = cleanRel;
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
  return isFileCandidate(code.trim(), true);
}

/** 明确的 file URL 可指向无扩展名文件，但有空格歧义时优先读到已知文件名。 */
function isFileCandidate(trimmed: string, allowFileUrl: boolean): boolean {
  if (!trimmed || trimmed.length > 4096 || /[\r\n\t<>"`|]/.test(trimmed)) return false;
  if (trimmed.startsWith(PIDECK_FILE_SCHEME) || /\s(?:&&|;|[\\/]|[a-z]:[\\/])/i.test(trimmed)) return false;
  const parsed = parseFileLinkTarget(trimmed);
  if (!parsed) return false;
  if (FILE_URL.test(trimmed)) return isAbsolutePath(parsed.path) && (allowFileUrl || hasKnownFileExtension(parsed.path));
  if (!hasKnownFileExtension(parsed.path)) return false;
  // 相对路径允许目录后的空格，不把 `git diff src/a.ts` 或邮箱当作文件名。
  const normalizedTrimmed = stripAtReferencePrefix(trimmed);
  if (/^[^\s\\/]+[\\/]/.test(normalizedTrimmed) || isAbsolutePath(normalizedTrimmed) || isHomePath(normalizedTrimmed)) return true;
  return /^[\p{L}\p{N}_.%()（）+-]+$/u.test(parsed.path);
}

/** 只为完整 HTTP(S) 地址生成外部链接，保持已有 %xx、query 和 fragment。 */
function webDestination(token: string): string | null {
  if (!/^https?:\/\/[^/?#\s<>`"\\()]+(?:[/?#][^\s<>`"\\]*)?$/i.test(token)) return null;
  return escapeDestination(token);
}

/** 只去掉句末标点和外层括号，保留文件名和网址中的成对括号。 */
function trimEnd(token: string): string {
  let depth = 0;
  for (let i = 0; i < token.length; i++) {
    if (token[i] === "(") depth++;
    if (token[i] === ")" && --depth < 0) return token.slice(0, i).replace(/[.,;:!?]+$/, "");
  }
  return token.replace(/[.,;:!?]+$/, "");
}

/** 从带目录的路径起点向后试到第一个完整文件名；不会跨过另一条绝对路径或 URL。 */
function plainTarget(text: string, start: number, first: string): string | null {
  const core = trimEnd(first);
  if (webDestination(core) || isFileCandidate(core, false)) return core;
  if (core !== first || !/[\\/]\S/.test(core) || core.startsWith("//")) return null;
  if (SCHEME.test(core) && !isWindowsDrivePath(core) && !FILE_URL.test(core)) return null;

  let end = start + core.length;
  while (text[end] === " " && end - start < 4096) {
    const next = text.slice(end, start + 4096).match(/^ +([^\s<>[\]"'`|，。；：！？、（）【】《》「」『』“”‘’,;]+)/);
    if (!next || isAbsolutePath(next[1]) || SCHEME.test(next[1])) break;
    end += next[0].length;
    const candidate = trimEnd(text.slice(start, end));
    if (isFileCandidate(candidate, false)) return candidate;
    if (candidate.length < end - start) break;
  }
  return FILE_URL.test(core) && isLikelyInlineCodeFilePath(core) ? core : null;
}

/** 在紧邻中文说明之前截断已完整的本地文件路径（如 `src/app.ts(12,5)和...`、`说明.md中的`）。 */
function trimBeforeTrailingCjk(token: string): string {
  if (/^(?:https?|file):\/\//i.test(token)) return token;
  const locAfterExt = /\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+)?|\(\d+(?:,\d+)?\)|#L\d+(?:C\d+)?)?(?=[\u3400-\u9fff])/g;
  let match: RegExpExecArray | null;
  while ((match = locAfterExt.exec(token))) {
    const end = match.index + match[0].length;
    const prefix = token.slice(0, end);
    if (isFileCandidate(prefix, false)) return prefix;
  }
  return token;
}

/** 整个 token 一次消费，避免把 URL、邮箱或未知协议中的子串再解释成文件。 */
function linkifyPlainSegment(text: string): string {
  const tokens = /(?:javascript|vbscript|data):[^\s<>`]+|https?:\/\/[^\s<>[\]"'`|，。；：！？、（）【】《》「」『』“”‘’]+|(?:\(\d+(?:,\d+)?\)|（[^（）\s]*）(?=[.\\/])|[^\s<>[\]"'`|，。；：！？、（）【】《》「」『』“”‘’,;])+/gi;
  let result = "";
  let from = 0;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(text))) {
    const raw = match[0]
      .replace(/^[({]+/, "")
      .replace(
        /^[\u3400-\u9fff]+(?=(?:https?|file):\/\/|[A-Za-z]:[\\/]|~[\\/]|@|\.\.?[\\/]|[A-Za-z0-9_.-]+[\\/]|[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}(?:$|[:#(]))/i,
        "",
      );
    const start = tokens.lastIndex - raw.length;
    const first = trimBeforeTrailingCjk(raw);
    const target = plainTarget(text, start, first);
    if (!target) continue;
    const href = webDestination(target) ?? encodePideckFileUrl(target);
    result += text.slice(from, start) + `[${target}](${href})`;
    from = start + target.length;
    tokens.lastIndex = from;
  }
  return result + text.slice(from);
}

/** 跳过转义字符及嵌套括号，避免把目的地中间的右括号当成链接结尾。 */
function closingDelimiter(text: string, start: number, close: string): number {
  let depth = 1;
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") i++;
    else if (close === ")" && (ch === "<" || ((ch === '"' || ch === "'") && /\s/.test(text[i - 1])))) {
      // <目的地> 或引号标题中的括号不参与 Markdown 链接的配对。
      const end = text.indexOf(ch === "<" ? ">" : ch, i + 1);
      if (end >= 0) i = end;
    }
    else if (ch === text[start]) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return -1;
}

/** 图片和普通链接共用目的地边界，标题不属于路径。 */
function imageRef(alt: string, destination: string): MarkdownImageRef | null {
  const body = destination.trim();
  const title = body.match(/\s+(["'])(.*?)\1$/);
  const src = body.slice(0, title?.index).trim().replace(/^<(.+)>$/, "$1").replace(/\\([()])/g, "$1");
  return src ? { alt, src, title: title?.[2] || undefined } : null;
}

interface LinePrefix {
  source: string;
  linked: string;
}

/** 提取模式只收集图片，不改写文本；两种模式共享 Markdown 保护范围。 */
function scanLine(line: string, images?: MarkdownImageRef[], prefix?: LinePrefix): string {
  if (/^\s{0,3}\[[^\]]+\]:/.test(line)) return line;
  const reuse = prefix && line.startsWith(prefix.source) ? prefix : undefined;
  let out = reuse?.linked ?? "";
  let i = reuse?.source.length ?? 0;

  const n = line.length;

  const flushPlain = (start: number, end: number) => {
    if (!images && end > start) {
      out += linkifyPlainSegment(line.slice(start, end));
    }
  };

  let plainStart = i;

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
        if (!images) {
          const inner = line.slice(i + tickCount, closeIdx).trim();
          const href = webDestination(inner) ?? (isLikelyInlineCodeFilePath(inner) ? encodePideckFileUrl(inner) : null);
          out += href ? `[${rawCodeSpan}](${href})` : rawCodeSpan;
        }
        i = closeIdx + tickCount;
        plainStart = i;
        continue;
      }
    }

    // 2. 已有 Markdown 图片或链接：![...](...) 或 [...](...)
    if ((ch === "!" && i + 1 < n && line[i + 1] === "[") || ch === "[") {
      const startBracket = ch === "!" ? i + 1 : i;
      const closeBracket = closingDelimiter(line, startBracket, "]");
      const open = closeBracket + 1;
      if (closeBracket > startBracket && (line[open] === "(" || line[open] === "[")) {
        const end = closingDelimiter(line, open, line[open] === "(" ? ")" : "]");
        if (end > open) {
          flushPlain(plainStart, i);
          // 标题或尖括号后补闭合符时，原来的右括号可能仍在目的地内。
          if (prefix && /[<"']/.test(line.slice(open, end))) prefix = undefined;
          if (!images) out += line.slice(i, end + 1);
          else if (ch === "!" && line[open] === "(") {
            const ref = imageRef(line.slice(startBracket + 1, closeBracket), line.slice(open + 1, end));
            if (ref) images.push(ref);
          } else if (ch === "[" && line.slice(i, closeBracket).includes("![")) {
            scanLine(line.slice(i + 1, closeBracket), images);
          }
          i = end + 1;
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
        if (SCHEME.test(inner) || inner.includes("@")) {
          flushPlain(plainStart, i);
          if (!images && FILE_URL.test(inner) && isLikelyInlineCodeFilePath(inner)) {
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

    // 未匹配的起始符可能在后续增量中闭合，不能越过它缓存。
    if (prefix && (ch === "`" || ch === "[" || ch === "<")) prefix = undefined;
    i++;
  }

  if (prefix) {
    // 空格可能属于目录路径，中文标点可能属于协议内容或全角括号内的文件名。
    const tail = line.slice(plainStart);
    const space = /[\\/]/.test(tail) ? -1 : tail.lastIndexOf(" ");
    const stop = /[:（]/.test(tail) ? -1 : Math.max(tail.lastIndexOf("。"), tail.lastIndexOf("，"));
    const end = plainStart + Math.max(space, stop) + 1;
    if (end > (reuse?.source.length ?? 0)) {
      flushPlain(plainStart, end);
      prefix.source = line.slice(0, end);
      prefix.linked = out;
      plainStart = end;
    }
  }
  flushPlain(plainStart, n);
  return images ? line : out;
}

interface LinkPrefix extends LinePrefix {
  fence: string;
  line: LinePrefix;
}

/** 仅处理围栏之外的正文，结束围栏必须同类且不短于开始围栏。 */
function scanMarkdown(markdown: string, images?: MarkdownImageRef[], prefix?: LinkPrefix): string {
  const reuse = prefix && markdown.startsWith(prefix.source) ? prefix : undefined;
  const start = reuse?.source.length ?? 0;
  const linked = reuse?.linked ?? "";
  let fence = reuse?.fence ?? "";
  const lines = markdown.slice(start).split("\n");

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    // 末行的路径、反引号和闭合围栏都可能被下一批增量改变，只记住它之前的状态。
    if (prefix && idx === lines.length - 1 && (idx > 0 || !reuse)) {
      prefix.source = markdown.slice(0, markdown.length - line.length);
      prefix.linked = linked + (idx > 0 ? lines.slice(0, idx).join("\n") + "\n" : "");
      prefix.fence = fence;
      prefix.line = { source: "", linked: "" };
    }
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && /^\s*$/.test(line.slice(fenceMatch[0].length))) fence = "";
      continue;
    }
    if (!fence) {
      const partial = idx === 0 || idx === lines.length - 1 ? prefix?.line : undefined;
      lines[idx] = scanLine(line, images, partial);
    }
  }

  return images ? markdown : linked + lines.join("\n");
}

/** 每段回复独享一个前缀，完成后释放，历史消息不留副本。 */
export function createStreamingFileLinker() {
  let prefix: LinkPrefix | undefined;
  return (markdown: string, live: boolean) => {
    if (live) prefix ??= { source: "", linked: "", fence: "", line: { source: "", linked: "" } };
    const result = scanMarkdown(markdown, undefined, prefix);
    if (!live) prefix = undefined;
    return result;
  };
}

export function linkifyUserFilePaths(markdown: string, stateDir?: string): string {
  if (!stateDir || !markdown.includes("@paste-")) return linkifyLocalFilePaths(markdown);
  const folder = stateDir.replace(/[\\/]+$/, "") + "/paste-files/";
  return linkifyLocalFilePaths(markdown.replace(/(^|[\s(])(@paste-[a-fA-F0-9]{20}\.txt)(?=$|[\s)])/g,
    (_, before, token) => before + "[" + token + "](" + encodePideckFileUrl(folder + token.slice(1)) + ")",
  ));
}

/** 正文与行内代码中的本地路径走 pideck-file，HTTP(S) 地址直接交给外部打开。 */
export function linkifyLocalFilePaths(markdown: string): string {
  return scanMarkdown(markdown);
}

/** 从 Markdown 正文中提取图片引用，用于灯箱多图切换。 */
export function extractMarkdownImages(markdown: string): MarkdownImageRef[] {
  const results: MarkdownImageRef[] = [];
  scanMarkdown(markdown, results);
  return results;
}
