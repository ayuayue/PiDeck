import { expect, open, test } from "nsh/test";
import { TextView, type TextViewTable } from "nsh/base";
import {
  computeTableLayout,
  createStreamingDocumentParser,
  MARKDOWN_TABLE_NODE,
  parseManagedDocument,
} from "./ui/markdownTable";

const preview = () => open("./testing/MarkdownTablePreview.tsx", { width: 900, height: 820, platform: "windows" });

function findType(node: { type: string; children?: any[] }, target: string): any {
  if (node.type === target) return node;
  for (const child of node.children ?? []) {
    const hit = findType(child, target);
    if (hit) return hit;
  }
  return null;
}

function collectMarkdownTables(nodes: any[], out: any[] = []): any[] {
  for (const node of nodes) {
    if (node.testID === "markdown-table") {
      const scroll = findType(node, "scroll");
      const grid = scroll?.children?.[0];
      out.push({
        outerWidth: node.frame.width,
        scrollWidth: scroll?.frame.width ?? 0,
        gridWidth: grid?.frame.width ?? 0,
      });
    }
    if (node.children) collectMarkdownTables(node.children, out);
  }
  return out;
}

test("parseManagedDocument 只接管真实表格和文字链接，普通正文仍走原生路径", () => {
  expect(parseManagedDocument("普通段落，没有表格", { tables: true })).toBeNull();
  expect(parseManagedDocument("行内竖线 `a | b` 不是表格", { tables: true })).toBeNull();

  const md = `前文\n\n| 层次 | 适用改动 |\n| --- | --- |\n| 热更新 | 仅改前端 |\n\n> | 嵌套列 | 值 |\n> | --- | --- |\n> | A | B |`;
  const doc = parseManagedDocument(md, { tables: true });
  expect(doc).not.toBeNull();
  const tableBlock = doc!.blocks.find((b) => b.type === "custom" && b.name === MARKDOWN_TABLE_NODE);
  expect(tableBlock).toBeDefined();
  const quote = doc!.blocks.find((b) => b.type === "blockquote");
  expect(quote && quote.type === "blockquote" && quote.children[0]?.type === "custom").toBe(true);
});

test("流式正文走原生 Markdown，收尾恢复工作台链接，表格仅重解析未闭合部分", () => {
  const parse = createStreamingDocumentParser();
  const link = "[变更](https://example.com)";
  expect(parse(link, true)).toBeNull();
  expect(parse(link, false)).toEqual(parseManagedDocument(link));
  const table = `| 项目 | 值 |\n| --- | --- |\n| ${link} | 1 |\n\n`;
  const prefix = parse(table, true)!;
  expect(prefix).toEqual(parseManagedDocument(table, { tables: true, streaming: true }));
  for (const tail of ["后文", "后文\n\n", "后文\n\n| 新表 |\n| --- |\n| 正在", `后文\n\n${table}`]) {
    const doc = parse(table + tail, true)!;
    expect(doc).toEqual(parseManagedDocument(table + tail, { tables: true, streaming: true }));
    expect(doc.blocks[0]).toBe(prefix.blocks[0]);
  }
  const replaced = table + "修订第一段";
  expect(parse(replaced, true)).toEqual(parseManagedDocument(replaced, { tables: true, streaming: true }));
  expect(parse(table, false)).toEqual(parseManagedDocument(table, { tables: true }));
  expect(parse(table, true)!.blocks[0]).not.toBe(prefix.blocks[0]);
});

test("流式表格前文被替换、引用回填和跨段结构与整篇解析一致", () => {
  const parse = createStreamingDocumentParser();
  const table = "| 项目 | 值 |\n| --- | --- |\n| [文件][id] | 1 |\n\n";
  for (const text of [table, table + "[id]: src/main.ts", table.replace("1", "2"),
    "```md\n" + table, "```md\n" + table + "```\n\n" + table,
    "- 第一项\n\n  第二段\n\n" + table, table + "[^1]\n\n[^1]: 注释", table + "<details>\n\n正文\n\n</details>"]) {
    expect(parse(text, true)).toEqual(parseManagedDocument(text, { tables: true, streaming: true }));
  }
});

test("链接菜单保留嵌套路径和表格内联代码的复制文本，锚点和图片由 TextView 处理", () => {
  const md = "> - [项目入口](src/main.ts:12)\n\n| 文件 |\n| --- |\n| [`README.md`](README.md) |";
  const doc = parseManagedDocument(md);
  expect(doc).not.toBeNull();
  expect(TextView.plainText(doc!)).toBe(TextView.plainText(TextView.parse(md)));
  const table = doc!.blocks[1];
  expect(table.type === "table" && table.rows?.[0][0].content[0].type).toBe("custom");
  expect(parseManagedDocument("[目录](#toc) ![示意图](logo.png)")).toBeNull();
});

test("computeTableLayout 按列内容分配比例并在超宽多列时切换到横滚方案", () => {
  const fourColDoc = TextView.parse(
    `| 层次 | 适用改动 | 产物与体积 | 是否增量 |
| --- | --- | --- | --- |
| **1. 代码包热更新（\`.nshpkg\`）** | 仅改前端 TSX / UI / 样式 / 文案 | \`nsh publish\` 生成签名 \`.nshpkg\`（全量约几百 KB） | **支持增量**：\`nsh update --previous-package\` 生成约几十 KB |`,
    { streaming: false },
  );
  const fourTable = fourColDoc.blocks[0] as Extract<(typeof fourColDoc.blocks)[number], { type: "table" }>;
  const widePlan = computeTableLayout(fourTable, 720);
  expect(widePlan.columnCount).toBe(4);
  expect(widePlan.overflows).toBe(false);
  expect(widePlan.gridTemplateColumns.includes("minmax(0,")).toBe(true);

  const tightPlan = computeTableLayout(fourTable, 320);
  expect(tightPlan.overflows).toBe(true);
  expect(tightPlan.totalWidth).toBeGreaterThan(320);

  const asymDoc = TextView.parse(
    `| ID | 路径 | 说明 |
| --- | --- | --- |
| 1 | \`ui/Timeline.tsx\` | 时间线消息渲染、过程组折叠、Markdown 表格自适应排版与滚动跟随 |`,
    { streaming: false },
  );
  const asymTable = asymDoc.blocks[0] as Extract<(typeof asymDoc.blocks)[number], { type: "table" }>;
  const asymPlan = computeTableLayout(asymTable, 720);
  expect(asymPlan.overflows).toBe(false);
  expect(asymPlan.columnWidths[2]).toBeGreaterThan(asymPlan.columnWidths[0] * 2);

  const eightCol: TextViewTable = {
    head: Array.from({ length: 8 }, (_, i) => ({ content: [{ type: "text", text: `字段列 ${i + 1}` }] })),
    rows: [
      Array.from({ length: 8 }, (_, i) => ({ content: [{ type: "text", text: `较长内容说明项 ${i + 1}` }] })),
    ],
  };
  const overflowPlan = computeTableLayout(eightCol, 720);
  expect(overflowPlan.overflows).toBe(true);
  expect(overflowPlan.totalWidth).toBeGreaterThan(720);

  const colspanTable: TextViewTable = {
    head: [],
    rows: [[{ content: [{ type: "text", text: "合并表头说明" }], colspan: 2 }]],
  };
  const spanPlan = computeTableLayout(colspanTable, 600);
  expect(spanPlan.columnCount).toBe(2);
  expect(spanPlan.overflows).toBe(false);
});

test("四列表格在默认宽与紧凑宽下均完整铺满正文列且不裁切右侧列", async () => {
  const app = await preview();
  await app.waitFor("是否增量");

  const colWide = app.layout("id:timeline-column")!;
  const h4Wide = app.layout("是否增量")!;
  expect(h4Wide.x + h4Wide.width).toBeLessThanOrEqual(colWide.x + colWide.width + 1);
  expect(app.shows("label:表格横向滚动条")).toBe(false);

  const wideTables = collectMarkdownTables(app.layoutTree());
  expect(wideTables.length).toBe(1);
  expect(wideTables[0].gridWidth).toBeLessThanOrEqual(wideTables[0].scrollWidth + 1);

  await app.setViewport(520, 820);
  await app.wait(250);
  const colNarrow = app.layout("id:timeline-column")!;
  const h4Narrow = app.layout("是否增量")!;
  expect(h4Narrow.x + h4Narrow.width).toBeLessThanOrEqual(colNarrow.x + colNarrow.width + 1);

  const narrowTables = collectMarkdownTables(app.layoutTree());
  expect(narrowTables[0].gridWidth).toBeLessThanOrEqual(narrowTables[0].scrollWidth + 1);
});

test("超宽多列表展示常驻横向滚动条并支持横向滚动查看最右侧列", async () => {
  const app = await preview();
  await app.press("label:all");
  await app.waitFor("label:表格横向滚动条");

  const tables = collectMarkdownTables(app.layoutTree());
  expect(tables.length).toBe(3);
  // 前两张常规表自适应不溢出，第三张 8 列宽表进入横向滚动模式
  expect(tables[0].gridWidth).toBeLessThanOrEqual(tables[0].scrollWidth + 1);
  expect(tables[1].gridWidth).toBeLessThanOrEqual(tables[1].scrollWidth + 1);
  expect(tables[2].gridWidth).toBeGreaterThan(tables[2].scrollWidth + 20);

  const rightHeaderBefore = app.layout("上线注意事项说明")!;
  expect(rightHeaderBefore.clipped).toBe(true);

  await app.wheel("编号", { x: 800, y: 0 });
  await app.wait(250);
  const rightHeaderAfter = app.layout("上线注意事项说明")!;
  expect(rightHeaderAfter.x).toBeLessThan(rightHeaderBefore.x);
  expect(rightHeaderAfter.clipped).toBe(false);
});

test("流式输出表格逐步增长时始终贴合正文列不溢出", async () => {
  const app = await preview();
  for (const step of ["streamHead", "streamRow", "streamDone"]) {
    await app.press(`label:${step}`);
    await app.wait(200);
    const col = app.layout("id:timeline-column")!;
    const h4 = app.layout("是否增量")!;
    expect(h4.x + h4.width).toBeLessThanOrEqual(col.x + col.width + 1);
    const tables = collectMarkdownTables(app.layoutTree());
    expect(tables.length).toBe(1);
    expect(tables[0].gridWidth).toBeLessThanOrEqual(tables[0].scrollWidth + 1);
  }
});
