// Rust 已限制为 registry.npmjs.org 的搜索端点。代理信息只经 stdin 传递。
const https = require('node:https');
const { url, proxy, limit } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
// 旧版 Node 会静默忽略 proxyEnv，不能因此把代理请求改为直连。
const [major, minor] = process.versions.node.split('.').map(Number);
const supportsProxy = major > 24 || (major === 24 && minor >= 5) || (major === 22 && minor >= 21);
if (proxy && !supportsProxy) process.exit(1);
const agent = new https.Agent({ proxyEnv: proxy ? { HTTPS_PROXY: proxy } : undefined });
const fail = () => process.exit(1);
setTimeout(fail, 15000).unref();
https.get(url, { agent, rejectUnauthorized: true }, response => {
  let size = 0;
  process.stdout.write(String(response.statusCode));
  response.on('data', chunk => {
    size += chunk.length;
    if (size > limit) fail();
    process.stdout.write(chunk);
  });
  response.on('error', fail);
  response.on('close', () => { if (!response.complete) fail(); });
}).on('error', fail);
