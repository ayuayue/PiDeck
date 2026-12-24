import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 握手非 101 时内建 WebSocket 丢掉状态和正文。探测请求是唯一能把 403「没开通」
 * 从「连不上」里分出来的路径，所以这里用本地 HTTP 服务钉住它读到的东西。
 */
const { probeVolcHandshake } = loadTsCommonJs("src/main/voice/volcStreamSocket.ts");
const { classifyVolcHandshakeFailure } = loadTsCommonJs("src/main/voice/volcErrorCodes.ts");

function listen(handler) {
	const server = createServer(handler);
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve(server));
	});
}

test("握手探测读到 403 正文，分类成没开通而不是网络失败", async () => {
	const seen = [];
	const server = await listen((req, res) => {
		seen.push({ url: req.url, resourceId: req.headers["x-api-resource-id"], upgrade: req.headers.upgrade });
		res.writeHead(403, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ error: "[resource_id=volc.seedasr.sauc.duration] requested resource not granted" }));
	});
	try {
		const address = server.address();
		const probe = await probeVolcHandshake(`ws://127.0.0.1:${address.port}/api/v3/sauc/bigmodel_async`, { "X-Api-Resource-Id": "volc.seedasr.sauc.duration", "X-Api-Access-Key": "tok-1" });
		assert.equal(probe.httpStatus, 403);
		const classified = classifyVolcHandshakeFailure(probe);
		assert.equal(classified.error, "notGranted");
		assert.equal(classified.detail.statusCode, "45000030");
		assert.equal(seen[0].resourceId, "volc.seedasr.sauc.duration");
		assert.equal(seen[0].upgrade, "websocket");
		assert.equal(JSON.stringify(seen).includes("tok-1"), false, "断言里不需要回显密钥，探测头只核对资源 ID");
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("探测遇到 101 不把成功升级当成失败", async () => {
	const server = await listen((_req, res) => {
		res.writeHead(101);
		res.end();
	});
	try {
		const address = server.address();
		assert.equal(await probeVolcHandshake(`ws://127.0.0.1:${address.port}/sauc`, {}), undefined);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});
