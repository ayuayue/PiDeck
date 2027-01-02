import { request } from "node:http";
import { text } from "node:stream/consumers";

// 回环请求独占连接，不复用全局连接池。只检查状态码时也读完响应，再关闭测试服务。
export async function loopbackRequest(url, { method, headers, body } = {}) {
	const response = await new Promise((resolve, reject) => {
		const req = request(url, { agent: false, method, headers }, resolve);
		req.on("error", reject);
		req.end(body);
	});
	return { status: response.statusCode, headers: response.headers, body: await text(response) };
}
