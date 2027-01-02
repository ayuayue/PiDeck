import { Buffer } from "buffer";
import { OffscreenCanvas } from "nsh";
import { tr } from "./i18n";
import { TextView } from "nsh/base";
import type { TextBlock } from "./api";
import { FONT_SANS, GAP, LAYOUT, SPACE, TYPE, type Palette } from "./theme";
import type { AssistantTurnEntry, TimelineEntry } from "./timelineModel";

export interface ShareImage { src: string; name: string; height: number }

export function turnCopyText(turn: AssistantTurnEntry): string {
  return turn.messages
    .flatMap((msg) => msg.blocks ?? [])
    .filter((block): block is TextBlock => block.type === "text")
    .map((block) => block.text.trim())
    .filter(Boolean)
    .join("\n\n");
}

export interface ShareMessage {
  role: "我" | "助手";
  body: string;
}

// 使用时间线的可见回复为单位，不带入思考、工具参数、系统通知和原始附件。
export function shareMessages(entries: TimelineEntry[], keys: ReadonlySet<string>): ShareMessage[] {
  const result: ShareMessage[] = [];
  for (const entry of entries) {
    if (!keys.has(entry.renderKey) || entry.kind === "notice") continue;
    if (entry.kind === "user") {
      const count = entry.message.images?.length || entry.message.imageCount;
      const body = [entry.message.text, count ? tr("[图片 ×%{count}]", { count }) : ""].filter(Boolean).join("\n\n");
      if (body) result.push({ role: "我", body });
    } else {
      const body = turnCopyText(entry);
      if (body) result.push({ role: "助手", body });
    }
  }
  return result;
}

function plain(body: string) {
  return TextView.plainText(TextView.parse(body, { html: false })).trim() || body;
}

export function shareText(messages: ShareMessage[], markdown: boolean) {
  return messages.map(({ role, body }) => {
    const text = markdown ? body : plain(body);
    if (messages.length === 1) return text;
    return markdown ? `## ${tr(role)}\n\n${text}` : `${tr("%{role}：", { role: tr(role) })}\n${text}`;
  }).join("\n\n");
}

// 每次只测一小段，避免超长代码行反复整行排版；按 Unicode 码点断行。
export function wrapShareLine(line: string, fits: (text: string) => boolean) {
  const chars = Array.from(line);
  const rows: string[] = [];
  for (let start = 0; start < chars.length;) {
    let lo = start + 1;
    let hi = Math.min(chars.length, start + 160);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(chars.slice(start, mid).join(""))) lo = mid;
      else hi = mid - 1;
    }
    rows.push(chars.slice(start, lo).join(""));
    start = lo;
  }
  return rows.length ? rows : [""];
}

export async function shareImages(messages: ShareMessage[], p: Palette): Promise<ShareImage[]> {
  const width = LAYOUT.contentMax;
  const margin = SPACE.xxl;
  const bodyWidth = width - 2 * margin;
  const font = `${TYPE.title}px ${FONT_SANS}`;
  const measure = new OffscreenCanvas(1, 1).getContext("2d");
  measure.font = font;
  const images: ShareImage[] = [];
  const rows: { text: string; y: number; heading: boolean }[] = [];
  let y = margin;
  const flush = async () => {
    const canvas = new OffscreenCanvas(width, y + margin);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = p.paper;
    ctx.fillRect(0, 0, width, canvas.height);
    ctx.textBaseline = "top";
    for (const row of rows) {
      ctx.fillStyle = row.heading ? p.graphite : p.ink;
      ctx.font = row.heading ? `600 ${TYPE.body}px ${FONT_SANS}` : font;
      ctx.fillText(row.text, margin, row.y, bodyWidth);
    }
    const png = await canvas.convertToBlob({ scale: 2 });
    const data = Buffer.from(new Uint8Array(await png.arrayBuffer())).toString("base64");
    images.push({ src: `data:image/png;base64,${data}`, name: `PiDeck-${images.length + 1}.png`, height: canvas.height });
    rows.length = 0;
    y = margin;
  };
  // 长对话按正文行分页，避免超过原生画布尺寸和单张图片保存上限。
  for (const { role, body } of messages) {
    let first = true;
    for (const line of plain(body).replace(/\t/g, "    ").split(/\r?\n/)) {
      for (const text of wrapShareLine(line, part => measure.measureText(part).width <= bodyWidth)) {
        if (y + (first ? GAP.section + TYPE.chatLine : 0) + TYPE.chatLine > 3200) await flush();
        if (first || !rows.length) {
          if (rows.length) y += GAP.section;
          rows.push({ text: first ? tr(role) : tr("%{role}（续）", { role: tr(role) }), y, heading: true });
          y += TYPE.chatLine;
          first = false;
        }
        rows.push({ text, y, heading: false });
        y += TYPE.chatLine;
      }
    }
  }
  if (rows.length) await flush();
  return images;
}
