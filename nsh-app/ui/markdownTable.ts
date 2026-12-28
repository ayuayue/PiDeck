import {
  TextView,
  type TextViewBlock,
  type TextViewDocument,
  type TextViewFootnote,
  type TextViewInline,
  type TextViewTable,
} from "nsh/base";

export const MARKDOWN_TABLE_NODE = "pideck-table";

const CHAR_PX = 7.5;
const CELL_CHROME_PX = 24;
const MIN_COL_PX = 48;
const READABLE_COL_CAP_PX = 104;
const MAX_HEADER_FLOOR_PX = 128;
const MAX_PREFERRED_PX = 360;
const MAX_SCROLL_COL_PX = 220;

export interface TableLayoutPlan {
  columnCount: number;
  columnWidths: number[];
  totalWidth: number;
  overflows: boolean;
  gridTemplateColumns: string;
}

function isWideChar(code: number): boolean {
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  );
}

function measureTextUnits(text: string, scale: number, mono = false): { lines: number[]; current: number } {
  const lines: number[] = [];
  let current = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") {
      lines.push(current);
      current = 0;
      continue;
    }
    const code = text.charCodeAt(i);
    if (isWideChar(code)) {
      current += 1.85 * scale;
    } else if (mono) {
      current += 1.08 * scale;
    } else if (" iIl1.,:;!|'\"()[]/".includes(ch)) {
      current += 0.65 * scale;
    } else {
      current += 1.0 * scale;
    }
  }
  return { lines, current };
}

function collectInlineUnits(
  inlines: TextViewInline[],
  scale: number,
  state: { max: number; cur: number },
): void {
  const flushLine = () => {
    if (state.cur > state.max) state.max = state.cur;
    state.cur = 0;
  };
  for (const node of inlines) {
    switch (node.type) {
      case "text": {
        const res = measureTextUnits(node.text, scale, false);
        for (const line of res.lines) {
          state.cur += line;
          flushLine();
        }
        state.cur += res.current;
        break;
      }
      case "code": {
        const res = measureTextUnits(node.code, scale, true);
        for (const line of res.lines) {
          state.cur += line;
          flushLine();
        }
        state.cur += res.current + 1.2;
        break;
      }
      case "keyboard": {
        const res = measureTextUnits(node.text, scale, true);
        state.cur += res.current + 1.6;
        break;
      }
      case "break": {
        flushLine();
        break;
      }
      case "image": {
        state.cur += 12;
        break;
      }
      case "math": {
        state.cur += Math.min(28, Math.max(4, node.tex.length * 0.9 * scale));
        break;
      }
      case "footnoteReference": {
        state.cur += 2;
        break;
      }
      case "strong": {
        collectInlineUnits(node.content, scale * 1.05, state);
        break;
      }
      case "emphasis":
      case "strikethrough":
      case "underline":
      case "superscript":
      case "subscript":
      case "small":
      case "highlight":
      case "textStyle":
      case "link": {
        collectInlineUnits(node.content, scale, state);
        break;
      }
      case "custom": {
        if (node.content?.length) {
          collectInlineUnits(node.content, scale, state);
        } else if (node.text) {
          const res = measureTextUnits(node.text, scale, false);
          state.cur += res.current;
        }
        break;
      }
    }
  }
}

export function measureCellUnits(inlines: TextViewInline[], isHeader = false): number {
  const state = { max: 0, cur: 0 };
  collectInlineUnits(inlines, isHeader ? 1.06 : 1, state);
  return Math.max(state.max, state.cur);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function rowColumnSpan(row: { colspan?: number }[]): number {
  let total = 0;
  for (const cell of row) {
    total += Math.max(1, cell.colspan ?? 1);
  }
  return total;
}

/**
 * 按单元格文本视觉宽度与容器可用宽度计算 Markdown 表格列宽方案：
 * - 能在容器内舒适换行容纳时，按内容权重分配 `minmax(0, <w>fr)` 并铺满 100%，彻底避免默认网格最小宽导致的静默裁切；
 * - 列数过多或容器过窄导致无法舒适容纳时，按可读列宽展开并交由外层横向滚动容器展示常驻滚动条。
 */
export function computeTableLayout(table: TextViewTable, availableWidth: number): TableLayoutPlan {
  const rows = table.rows ?? [];
  const columnCount = Math.max(
    1,
    rowColumnSpan(table.head),
    ...rows.map(rowColumnSpan),
  );

  const headerUnits = new Array<number>(columnCount).fill(0);
  const bodyUnits = new Array<number>(columnCount).fill(0);

  const recordRow = (
    row: { content: TextViewInline[]; colspan?: number }[],
    target: number[],
    isHeader: boolean,
  ) => {
    let col = 0;
    for (const cell of row) {
      const span = Math.max(1, cell.colspan ?? 1);
      const units = measureCellUnits(cell.content, isHeader);
      const perCol = span === 1 ? units : units / span;
      for (let offset = 0; offset < span && col + offset < columnCount; offset++) {
        if (perCol > target[col + offset]) {
          target[col + offset] = perCol;
        }
      }
      col += span;
    }
  };

  if (table.head.length > 0) recordRow(table.head, headerUnits, true);
  for (const row of rows) recordRow(row, bodyUnits, false);

  const preferred = new Array<number>(columnCount);
  const minWidths = new Array<number>(columnCount);

  for (let i = 0; i < columnCount; i++) {
    const headerPx = headerUnits[i] > 0 ? Math.ceil(headerUnits[i] * CHAR_PX + CELL_CHROME_PX) : MIN_COL_PX;
    const bodyPx = bodyUnits[i] > 0 ? Math.ceil(bodyUnits[i] * CHAR_PX + CELL_CHROME_PX) : MIN_COL_PX;
    const pref = clamp(Math.max(headerPx, bodyPx), MIN_COL_PX, MAX_PREFERRED_PX);
    preferred[i] = pref;
    const headerFloor = Math.min(headerPx, MAX_HEADER_FLOOR_PX);
    minWidths[i] = Math.min(pref, Math.max(READABLE_COL_CAP_PX, headerFloor));
  }

  const avail = Math.max(240, Math.floor(availableWidth));
  const sumMin = minWidths.reduce((acc, w) => acc + w, 0);
  const sumPref = preferred.reduce((acc, w) => acc + w, 0);

  if (sumMin <= avail) {
    let widths: number[];
    if (sumPref <= avail) {
      const extra = avail - sumPref;
      widths = preferred.map((pref) => Math.max(MIN_COL_PX, Math.round(pref + (extra * pref) / sumPref)));
    } else {
      const extra = avail - sumMin;
      const demands = preferred.map((pref, i) => Math.max(0, pref - minWidths[i]));
      const totalDemand = demands.reduce((acc, d) => acc + d, 0);
      widths = minWidths.map((minW, i) =>
        totalDemand > 0
          ? Math.max(MIN_COL_PX, Math.round(minW + (extra * demands[i]) / totalDemand))
          : Math.max(MIN_COL_PX, Math.round((avail * minW) / sumMin)),
      );
    }
    return {
      columnCount,
      columnWidths: widths,
      totalWidth: avail,
      overflows: false,
      gridTemplateColumns: widths.map((w) => `minmax(0, ${Math.max(1, w)}fr)`).join(" "),
    };
  }

  const widths = minWidths.map((minW, i) => Math.max(minW, Math.min(preferred[i], MAX_SCROLL_COL_PX)));
  const totalWidth = widths.reduce((acc, w) => acc + w, 0);
  return {
    columnCount,
    columnWidths: widths,
    totalWidth,
    overflows: true,
    // 外层容器固定为 totalWidth，内部用 fr 铺满 100%，避免 1px 左侧边框触发 TextView 内部 tableScroll 吞掉首帧横滚
    gridTemplateColumns: widths.map((w) => `minmax(0, ${Math.max(1, w)}fr)`).join(" "),
  };
}

function replaceTableBlocks(blocks: TextViewBlock[], counter: { count: number }): TextViewBlock[] {
  return blocks.map((block): TextViewBlock => {
    if (block.type === "table") {
      counter.count += 1;
      return {
        type: "custom",
        name: MARKDOWN_TABLE_NODE,
        data: block,
      };
    }
    if (block.type === "blockquote") {
      return { ...block, children: replaceTableBlocks(block.children, counter) };
    }
    if (block.type === "list") {
      return {
        ...block,
        items: block.items.map((item) => ({
          ...item,
          children: replaceTableBlocks(item.children, counter),
        })),
      };
    }
    if (block.type === "details") {
      return { ...block, children: replaceTableBlocks(block.children, counter) };
    }
    return block;
  });
}

function replaceFootnoteTables(
  footnotes: TextViewFootnote[] | undefined,
  counter: { count: number },
): TextViewFootnote[] | undefined {
  if (!footnotes?.length) return footnotes;
  return footnotes.map((fn) => ({
    ...fn,
    children: replaceTableBlocks(fn.children, counter),
  }));
}

/**
 * 仅在 Markdown 含真实表格块时返回替换了 `table` 节点的文档；
 * 无表格时返回 `null`，保持 `<TextView markdown={...}>` 的原生零开销路径。
 */
export function parseMarkdownWithManagedTables(
  markdown: string,
  streaming: boolean,
): TextViewDocument | null {
  if (!markdown || (!markdown.includes("|") && !markdown.includes("<table"))) {
    return null;
  }
  const doc = TextView.parse(markdown, { streaming });
  const counter = { count: 0 };
  const blocks = replaceTableBlocks(doc.blocks, counter);
  const footnotes = replaceFootnoteTables(doc.footnotes, counter);
  if (counter.count === 0) return null;
  return footnotes ? { blocks, footnotes } : { blocks };
}
