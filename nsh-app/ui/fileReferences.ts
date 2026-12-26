/** 只生成可编辑的路径文本，不读取文件，也不把绝对路径发给模型。 */
export function projectFilePath(root: string, uri: string): string | null {
  if (!root || !/^file:\/\//i.test(uri) || /[?#]|%2f|%5c/i.test(uri)) return null;
  try {
    const url = new URL(uri);
    const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(root);
    const base = (windows ? root.replace(/\\/g, "/") : root).replace(/\/+$/, "") + "/";
    let path = decodeURIComponent(url.pathname);
    if (url.hostname) path = `//${url.hostname}${path}`;
    else if (windows) path = path.replace(/^\/([a-z]:\/)/i, "$1");
    const prefix = path.slice(0, base.length);
    if (windows ? prefix.toLowerCase() !== base.toLowerCase() : prefix !== base) return null;
    const relative = path.slice(base.length);
    return validFilePath(relative) ? relative : null;
  } catch {
    return null;
  }
}

export function validFilePath(path: string): boolean {
  return !/[\x00-\x1f\\]/.test(path) && !/^[a-z]:/i.test(path) &&
    path.split("/").every((part) => !!part && part !== "." && part !== "..");
}

export function fileTrigger(text: string, caret: number) {
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  const fileMatch = before.match(/(^|[\s(])@([^\s@]*)$/);
  if (fileMatch && !fileMatch[2]?.startsWith('"') && !after.startsWith('"')) {
    const query = fileMatch[2] ?? "";
    const tail = after.match(/^[^\s@]*/)?.[0] ?? "";
    return {
      kind: "file" as const,
      query: query + tail,
      start: caret - query.length - 1,
      end: caret + tail.length,
    };
  }
  return null;
}

export function referenceText(text: string, start: number, end: number, paths: string[]): string {
  const before = start > 0 && !/[\s(]/.test(text[start - 1]) ? " " : "";
  const after = end < text.length && /\s/.test(text[end]) ? "" : " ";
  return before + paths.map(fileReference).join(" ") + after;
}

function fileReference(path: string): string {
  return "@" + (/[\s"@]/.test(path) ? JSON.stringify(path) : path);
}
