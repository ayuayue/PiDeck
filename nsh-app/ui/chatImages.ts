import { tr } from "./i18n";
import { Buffer } from "buffer";
import { readFile, stat } from "fs/promises";
import { fileURLToPath } from "url";
import { FileDialog } from "nsh/desktop";
import type { ChatImage } from "./api";

export const IMAGE_LIMIT = 4 * 1024 * 1024;
export type ImageSource = File | string;

export function pickImages() {
  return FileDialog.openFiles({ title: tr("添加图片"), filters: [{ name: tr("图片"), extensions: ["png", "jpg", "jpeg", "webp"] }] });
}

class ImageInputError extends Error {}

/** 只展示应用自己的校验文案，避免系统异常带出本地路径。 */
export function imageReadMessage(error: unknown, sources?: ImageSource[]): string {
  if (error instanceof ImageInputError) return tr(error.message);
  if (!sources) return tr("图片读取失败，请点击添加图片重新选择");
  return typeof sources[0] === "string"
    ? tr("无法读取图片文件，请尝试粘贴截图")
    : tr("无法读取图片内容，请重新复制图片或点击添加图片");
}

function checkSize(size: number) {
  if (size > IMAGE_LIMIT) throw new ImageInputError("单张图片不能超过 4 MiB");
}

async function readBytes(source: ImageSource) {
  if (typeof source !== "string") {
    checkSize(source.size);
    return source.bytes();
  }
  // 只使用 NSH 授予的本地文件权限；不读取网络链接，也不请求全盘权限。
  const path = /^file:/i.test(source) ? fileURLToPath(source) : source;
  const info = await stat(path);
  if (!info.isFile()) throw new ImageInputError("请选择图片文件");
  checkSize(info.size);
  return readFile(path);
}

function mime(bytes: Uint8Array): ChatImage["mimeType"] {
  const header = Buffer.from(bytes.subarray(0, 12)).toString("hex");
  if (header.startsWith("89504e470d0a1a0a")) return "image/png";
  if (header.startsWith("ffd8ff")) return "image/jpeg";
  if (header.startsWith("52494646") && header.endsWith("57454250")) return "image/webp";
  throw new ImageInputError("图片格式无效，请使用 PNG、JPEG 或 WebP");
}

export async function addImages(current: ChatImage[], sources: ImageSource[]): Promise<ChatImage[]> {
  if (current.length + sources.length > 4) throw new ImageInputError("每条消息最多添加 4 张图片");
  const next = current.slice();
  let total = current.reduce((sum, image) => sum + Math.floor(image.data.replace(/=+$/, "").length * 3 / 4), 0);
  for (const source of sources) {
    const bytes = await readBytes(source);
    checkSize(bytes.length);
    total += bytes.length;
    if (total > 2 * IMAGE_LIMIT) throw new ImageInputError("每条消息的图片合计不能超过 8 MiB");
    next.push({ type: "image", mimeType: mime(bytes), data: Buffer.from(bytes).toString("base64") });
  }
  return next;
}
