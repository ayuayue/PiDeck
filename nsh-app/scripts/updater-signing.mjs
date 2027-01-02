import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function validateUpdaterSigning(env, config) {
  if (!env.NSH_MANIFEST_SECRET) throw new Error('缺少 NSH_MANIFEST_SECRET；无法生成客户端可验证的更新清单');
  const seed = Buffer.from(env.NSH_MANIFEST_SECRET.trim(), 'base64');
  if (seed.length !== 32) throw new Error('NSH_MANIFEST_SECRET 必须是 NSH 生成的 32 字节 base64 私钥');
  const privateKey = createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der', type: 'pkcs8',
  });
  const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  if (publicKey !== config.updater?.publicKey) throw new Error('NSH_MANIFEST_SECRET 与 nsh.json 的 updater.publicKey 不匹配');
  const hasSecret = Boolean(env.NSH_RELEASE_SECRET);
  const hasCert = Boolean(env.NSH_RELEASE_CERT);
  if (hasSecret !== hasCert || (env.NSH_REQUIRE_PACKAGE_KEY === 'true' && !hasSecret)) {
    throw new Error('代码包签名必须同时配置 NSH_RELEASE_SECRET / NSH_RELEASE_CERT');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = JSON.parse(readFileSync(new URL('../nsh.json', import.meta.url), 'utf8'));
    validateUpdaterSigning(process.env, config);
    console.log('NSH 更新签名配置校验通过');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
