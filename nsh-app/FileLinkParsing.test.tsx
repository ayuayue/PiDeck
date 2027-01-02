import { linkifyUserFilePaths } from "./ui/fileLinks";
import { TextView } from "nsh/base";
import { expect, test } from "nsh/test";
import {
  createStreamingFileLinker,
  decodePideckFileUrl,
  encodePideckFileUrl,
  extractMarkdownImages,
  isLikelyInlineCodeFilePath,
  isLocalImageSrc,
  linkifyLocalFilePaths,
  parseFileLinkTarget,
} from "./ui/fileLinks";

test("长粘贴引用指向独立数据目录，普通项目路径和相似名称保持原样", () => {
  const token = "@paste-0123456789abcdef0123.txt";
  const input = `看 (${token}) @src/main.ts ${token}.bak`;
  const linked = linkifyUserFilePaths(input, "C:/fixture data/");
  expect(linked.includes(encodePideckFileUrl("C:/fixture data/paste-files/" + token.slice(1)))).toBe(true);
  expect(linked.includes(encodePideckFileUrl("C:/fixture data/paste-files/" + token.slice(1) + ".bak"))).toBe(false);
  expect(linked.includes(linkifyLocalFilePaths("@src/main.ts"))).toBe(true);
  expect(linkifyUserFilePaths(input)).toBe(linkifyLocalFilePaths(input));
});

test("流式链接逐段追加、修订和收尾与整篇扫描一致，跨行保留围栏状态", () => {
  const linkify = createStreamingFileLinker();
  let text = "";
  for (const chunk of ["src/a.", "ts:3\r\n``", "``ts\ninside.ts\n", "```\n~~~\n", "````", "extra\nstill.ts\n", "`````\n`file", ".md`\nREADME", ".md"]) {
    text += chunk;
    expect(linkify(text, true)).toBe(linkifyLocalFilePaths(text));
  }
  for (const revised of ["~~~\ninner.ts\n", "new.ts", "", "a.ts\nb.md"]) {
    expect(linkify(revised, true)).toBe(linkifyLocalFilePaths(revised));
  }
  expect(linkify("a.ts\nb.md:5", false)).toBe(linkifyLocalFilePaths("a.ts\nb.md:5"));
});

/** 用 NSH 自己的 Markdown 解析器检查链接实际目的地，而非只检查字符串前缀。 */
function destinations(markdown: string) {
  return TextView.parse(markdown).blocks
    .flatMap((block) => block.type === "paragraph" ? block.content : [])
    .flatMap((node) => node.type === "link" ? [node.url] : []);
}

test("Windows 的 /C:/ 和 file URL 按盘符解析，保留项目内路径、图片、行列", () => {
  for (const prefix of ["/C:/", "file:///C:/", "file://localhost/C:/"]) {
    const target = `${prefix}repo/图%20片/(新版).PNG?raw=1#L12C3-L15`;
    const parsed = parseFileLinkTarget(target, "c:\\Repo");
    expect(parsed?.absolutePath).toBe("C:\\repo\\图 片\\(新版).PNG");
    expect(parsed?.relativePath).toBe("图 片/(新版).PNG");
    expect(parsed?.displayName).toBe("(新版).PNG:12:3");
    expect(parsed?.isImage).toBe(true);
  }
});

test("UNC、Unix 及相对路径按段归一化，不把越界路径当项目内文件", () => {
  const unc = parseFileLinkTarget("file://server/share/a%20b.ts:9:2", "\\\\server\\share");
  expect(unc?.absolutePath).toBe("\\\\server\\share\\a b.ts");
  expect(unc?.relativePath).toBe("a b.ts");
  expect(unc?.displayName).toBe("a b.ts:9:2");
  expect(parseFileLinkTarget("file:///tmp/图%2520片.png")?.path).toBe("/tmp/图%20片.png");
  expect(parseFileLinkTarget("src/../../x.ts", "/app")?.relativePath).toBe(undefined);
  expect(parseFileLinkTarget("src/../../x.ts")?.relativePath).toBe(undefined);
});

test("本地包装可逆且对括号安全，不重复包装或改变百分号语义", () => {
  const raw = "file:///C:/a%20b/图(1).png#L9";
  const href = encodePideckFileUrl(raw);
  expect(href).not.toContain("(");
  expect(href).not.toContain(")");
  expect(encodePideckFileUrl(href)).toBe(href);
  expect(decodePideckFileUrl(href)).toBe(raw);
  expect(parseFileLinkTarget(href)?.path).toBe("C:/a b/图(1).png");
});

test("正文保留完整的带空格、括号和中文的路径，不吞掉相邻标点或说明", () => {
  for (const raw of [
    "C:\\Program Files (x86)\\项目\\图 (2).png",
    "/Users/me/My Project/源文件.ts:3:7",
    "/C:/work/a(b).tsx#L2C4",
    "file://localhost/tmp/示例%20图(1).jpg",
    "file:///C:/my folder/a.png",
    "\\\\host\\share\\项目\\图.png",
    "./素材/截图 (1).png",
    "assets/截图（新版）.png",
    "C:/work/foo.ts:2:3-5:6",
    "src\\main.ts:4",
  ]) {
    const result = linkifyLocalFilePaths(`查看（${raw}），结束。`);
    expect(result).toBe(`查看（[${raw}](${encodePideckFileUrl(raw)})），结束。`);
    expect(linkifyLocalFilePaths(result)).toBe(result);
  }
});

test("裸文件名、相对路径及行内代码使用同一套位置规则，命令不当作路径", () => {
  const names = ["README.md", "App.tsx:7:1", "package.json", "Dockerfile", "截图.png", "src/a.ts#L2-L5"];
  const text = names.join("、");
  expect(linkifyLocalFilePaths(text)).toBe(names.map((name) => `[${name}](${encodePideckFileUrl(name)})`).join("、"));
  const path = "assets/my 图 (1).webp";
  expect(isLikelyInlineCodeFilePath(path)).toBe(true);
  expect(linkifyLocalFilePaths(`查看 \`${path}\`.`)).toBe(`查看 [\`${path}\`](${encodePideckFileUrl(path)}).`);
  const other = "`git diff src/a.ts` `npm run build` `src/a.ts && cat b.ts` `/a.ts /b.ts` `v1.2.3` user@demo.ts example.com";
  expect(linkifyLocalFilePaths(other)).toBe(other);
});

test("NSH Markdown 解析后文件和网页目的地完整，行内代码保留代码样式", () => {
  const file = "C:\\工作 目录\\图(1).png";
  const web = "https://example.org/a(b)/main.ts?q=a%20b&x=2#L3";
  const href = "https://example.org/a%28b%29/main.ts?q=a%20b&x=2#L3";
  const output = linkifyLocalFilePaths(`(${file}), ${web}。\`${web}\`！`);
  expect(destinations(output)).toEqual([encodePideckFileUrl(file), href, href]);
  expect(output).toContain(`[\`${web}\`](${href})！`);
  expect(linkifyLocalFilePaths(output)).toBe(output);
});

test("文件与网址相邻时分别链接，不把说明和分隔符并入目的地", () => {
  const file = "file:///tmp/a%20b.png";
  const web = "https://example.org/x.ts";
  const result = linkifyLocalFilePaths(`${file} 和 README.md / b.png，参见${web}。`);
  expect(result).toBe(`[${file}](${encodePideckFileUrl(file)}) 和 [README.md](${encodePideckFileUrl("README.md")}) / [b.png](${encodePideckFileUrl("b.png")})，参见[${web}](${web})。`);
});

test("已有 Markdown、尖括号自链、引用链接和不同长度围栏内容保持原样", () => {
  const md = [
    "[README.md](file:///C:/a(b).md#L1) ![图.png](<assets/a (1).png> \"图\")",
    "[![图](a.png)](https://example.com/a.ts) [\`a.ts\`](b.ts)",
    "<https://example.com/x.ts> [README.md][ref]",
    '![图](</tmp/x)a.png>) [说明](foo.ts "标题 ) a.ts")',
    "[ref]: https://example.com/a.ts",
    "~~~~md", "~~~", "https://example.org README.md", "~~~~",
    "```", "`a.ts` ![图](skip.png)", "```",
  ].join("\n");
  expect(linkifyLocalFilePaths(md)).toBe(md);
});

test("未知或危险协议不能作为本地文件或图片，不能在地址内部再找路径", () => {
  for (const bad of [
    "javascript:src/x.ts", "javascript:1", 'javascript:alert("a.ts")', "data:text/plain,src/x.ts",
    "blob:https://host/a.png", "custom://host/a.ts", "x://host/a.ts", "//host/a.png", "javascript%3Afoo.png", "a%00.png",
  ]) {
    expect(parseFileLinkTarget(bad)).toBeNull();
    expect(parseFileLinkTarget(encodePideckFileUrl(bad))).toBeNull();
    expect(isLocalImageSrc(bad)).toBe(false);
    expect(linkifyLocalFilePaths(`${bad} \`${bad}\``)).toBe(`${bad} \`${bad}\``);
  }
});

test("图片提取识别括号、空格、标题和尖括号，排除代码示例", () => {
  const md = '![图](<assets/a (1).png> "大图") `![跳过](skip.png)` [![截图](file:///tmp/b(2).jpg)](README.md)';
  expect(extractMarkdownImages(md)).toEqual([
    { alt: "图", src: "assets/a (1).png", title: "大图" },
    { alt: "截图", src: "file:///tmp/b(2).jpg", title: undefined },
  ]);
});
