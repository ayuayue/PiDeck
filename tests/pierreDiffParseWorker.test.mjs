import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 差异解析 worker 回归：
 * - 必须把 preferredDiffLib 透传给 parseDiffFromFile（WASM，不能默认回落 jsdiff）；
 * - 两侧内容都带稳定 cacheKey，失效的重复高亮/重复解析缓存；
 * - 成功与失败都要带同一个请求 id 回传，主线程据此丢弃过期结果。
 */

function loadWorker() {
	const posted = [];
	const parsed = [];
	let scope = null;
	loadTsCommonJs("src/renderer/src/workers/pierreDiffParseWorker.ts", {
		stubs: {
			"@pierre/diffs": {
				parseDiffFromFile(oldFile, newFile, options) {
					parsed.push({ oldFile, newFile, options });
					if (newFile.contents === "__boom__") throw new Error("parse failed");
					return { name: newFile.name, hunks: [], additionLines: [], deletionLines: [], cacheKey: "ck:test", inputOptions: options };
				},
			},
		},
		globals: {
			self: {
				set onmessage(handler) {
					scope = { handler };
				},
				get onmessage() {
					return scope?.handler ?? null;
				},
				postMessage(message) {
					posted.push(message);
				},
			},
		},
	});
	return { scope, posted, parsed };
}

test("worker parses with the requested diff options and reports success", () => {
	const { scope, posted, parsed } = loadWorker();
	assert.equal(typeof scope.handler, "function");
	scope.handler({
		data: {
			id: 7,
			fileName: "a.ts",
			oldContent: "old",
			newContent: "new",
			parseOptions: { context: 0, preferredDiffLib: "@pierre/patches" },
		},
	});
	assert.equal(parsed.length, 1);
	assert.equal(parsed[0].options.preferredDiffLib, "@pierre/patches");
	assert.equal(parsed[0].options.context, 0);
	assert.equal(posted.length, 1);
	assert.equal(posted[0].id, 7);
	assert.equal(posted[0].ok, true);
	assert.equal(posted[0].fileDiff.name, "a.ts");
});

test("worker derives stable content cache keys including the file name for both sides", () => {
	const { scope, parsed } = loadWorker();
	const request = { id: 1, fileName: "a.ts", oldContent: "same", newContent: "diff", parseOptions: {} };
	scope.handler({ data: request });
	scope.handler({ data: { ...request, id: 2 } });
	scope.handler({ data: { ...request, id: 3, fileName: "b.py" } });
	assert.equal(parsed[0].oldFile.cacheKey, parsed[1].oldFile.cacheKey);
	assert.equal(parsed[0].newFile.cacheKey, parsed[1].newFile.cacheKey);
	assert.match(parsed[0].oldFile.cacheKey, /^old:a\.ts:/);
	assert.match(parsed[0].newFile.cacheKey, /^new:a\.ts:/);
	assert.notEqual(parsed[0].oldFile.cacheKey, parsed[2].oldFile.cacheKey, "不同文件同内容不能共用高亮缓存键");
});

test("worker reports failures with the request id instead of throwing", () => {
	const { scope, posted } = loadWorker();
	scope.handler({ data: { id: 9, fileName: "a.ts", oldContent: "x", newContent: "__boom__", parseOptions: {} } });
	assert.equal(posted.length, 1);
	assert.equal(posted[0].id, 9);
	assert.equal(posted[0].ok, false);
	assert.equal(posted[0].error, "parse failed");
});
