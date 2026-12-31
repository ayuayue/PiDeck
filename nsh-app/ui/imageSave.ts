import { tr } from "./i18n";
import { Buffer } from "buffer";
import { writeFile } from "fs/promises";
import { FileDialog, type SaveFileOptions } from "nsh/desktop";
import type { LightboxImageItem } from "./workbench";

// fs/promises 的单次写入上限；先检查，避免选定目标后才发现图片无法保存。
const MAX_SAVE_BYTES = 8 * 1024 * 1024;
const IMAGE_EXTENSIONS: Record<string, string[]> = {
  "image/png": ["png"], "image/jpeg": ["jpg", "jpeg"], "image/webp": ["webp"],
  "image/gif": ["gif"], "image/avif": ["avif"], "image/svg+xml": ["svg"],
  "image/bmp": ["bmp"], "image/x-icon": ["ico"], "image/tiff": ["tiff", "tif"],
};

interface ImageSaveIO {
  choose: (options: SaveFileOptions) => Promise<string | null>;
  write: (path: string, bytes: Uint8Array) => Promise<void>;
  fetch: typeof fetch;
}
const imageSaveIO: ImageSaveIO = { choose: options => FileDialog.saveFile(options), write: writeFile, fetch };

/** 保存当前图片的原始字节；仅写系统另存为对话框明确选定的目标，取消不写盘。 */
export async function saveLightboxImage(item: LightboxImageItem, io: ImageSaveIO = imageSaveIO): Promise<string | null> {
  let bytes: Uint8Array;
  let mime: string;
  if (item.src.startsWith("data:")) {
    const comma = item.src.indexOf(",");
    if (comma < 0 || comma > 128) throw new Error(tr("图片数据格式无效"));
    const match = /^data:(image\/[a-z0-9.+-]+);base64$/i.exec(item.src.slice(0, comma));
    if (!match) throw new Error(tr("图片数据格式无效"));
    // 不对整段 base64 跑重复匹配：大图在 QuickJS 正则引擎中会产生巨额回溯内存。
    if (item.src.length - comma - 1 > Math.ceil(MAX_SAVE_BYTES / 3) * 4) throw new Error(tr("保存图片不能超过 8 MiB"));
    const encoded = item.src.slice(comma + 1);
    if (!encoded || /[^a-z0-9+/=\s]/i.test(encoded)) throw new Error(tr("图片数据格式无效"));
    mime = match[1].toLowerCase();
    bytes = Buffer.from(encoded, "base64");
  } else {
    // 只在用户主动保存时读取当前预览源，不跟随 rawSrc 去读取另一个本地路径。
    const response = await io.fetch(item.src);
    if (!response.ok) throw new Error(tr("读取图片失败（%{status}）", { status: response.status }));
    mime = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const size = Number(response.headers.get("content-length"));
    if (size > MAX_SAVE_BYTES) throw new Error(tr("保存图片不能超过 8 MiB"));
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  const extensions = IMAGE_EXTENSIONS[mime];
  if (!extensions || !bytes.length) throw new Error(tr("图片数据或格式无效"));
  if (bytes.length > MAX_SAVE_BYTES) throw new Error(tr("保存图片不能超过 8 MiB"));
  const hint = item.name || item.alt || item.path || item.rawSrc || "图片";
  let name = (hint.split(/[\\/]/).pop() || "图片").replace(/[<>:"|?*\u0000-\u001f]/g, "_");
  if (!extensions.includes(name.split(".").pop()?.toLowerCase() ?? "")) {
    name = `${name.replace(/\.[a-z0-9]+$/i, "") || "图片"}.${extensions[0]}`;
  }
  const path = await io.choose({ title: tr("保存图片"), fileName: name, filters: [{ name: tr("图片"), extensions }] });
  if (!path) return null;
  await io.write(path, bytes);
  return path;
}
