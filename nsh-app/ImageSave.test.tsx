import { expect, test } from "nsh/test";
import { saveLightboxImage } from "./ui/imageSave";
import type { SaveFileOptions } from "nsh/desktop";

const src = "data:image/png;base64,iVBORw0KGgo=";

function storage(path: string | null = "C:\\Pictures\\保存.png") {
  const choices: SaveFileOptions[] = [];
  const writes: { path: string; bytes: number[] }[] = [];
  const reads: string[] = [];
  return {
    choices, writes, reads,
    io: {
      choose: async (options: SaveFileOptions) => { choices.push(options); return path; },
      write: async (target: string, bytes: Uint8Array) => { writes.push({ path: target, bytes: Array.from(bytes) }); },
      fetch: async (input: Parameters<typeof fetch>[0]) => {
        reads.push(String(input));
        return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
      },
    },
  };
}

test("保存图片只写用户选择的目标，保留原始字节并按 MIME 补正确扩展名", async () => {
  const s = storage();
  expect(await saveLightboxImage({ src, name: "图片 1" }, s.io)).toBe("C:\\Pictures\\保存.png");
  expect(s.choices).toEqual([{ title: "保存图片", fileName: "图片 1.png", filters: [{ name: "图片", extensions: ["png"] }] }]);
  expect(s.writes).toEqual([{ path: "C:\\Pictures\\保存.png", bytes: [137, 80, 78, 71, 13, 10, 26, 10] }]);
  expect(s.reads).toEqual([]);
});

test("取消另存为不创建文件；非法数据和超限在选择目标前拒绝", async () => {
  const s = storage(null);
  expect(await saveLightboxImage({ src }, s.io)).toBe(null);
  expect(s.writes).toEqual([]);
  for (const invalid of ["data:text/plain;base64,aGVsbG8=", "data:image/png;base64,%%%", "data:image/png;base64," + "A".repeat(12 * 1024 * 1024)]) {
    let failed = false;
    try { await saveLightboxImage({ src: invalid }, s.io); } catch { failed = true; }
    expect(failed).toBe(true);
  }
  expect(s.choices.length).toBe(1);
  expect(s.writes).toEqual([]);
});

test("网络预览保存使用当前源，保留 JPEG 字节和扩展名，不把 rawSrc 当本地路径读取", async () => {
  const s = storage();
  await saveLightboxImage({ src: "https://example.invalid/current", rawSrc: "C:\\private\\other.png", name: "图.png" }, s.io);
  expect(s.reads).toEqual(["https://example.invalid/current"]);
  expect(s.choices[0].fileName).toBe("图.jpg");
  expect(s.writes[0].bytes).toEqual([1, 2, 3]);
});

test("写入错误向调用方报告，不伪报保存成功", async () => {
  const s = storage();
  let error = "";
  try {
    await saveLightboxImage({ src }, { ...s.io, write: async () => { throw new Error("拒绝写入"); } });
  } catch (e) { error = e instanceof Error ? e.message : String(e); }
  expect(error).toBe("拒绝写入");
});
