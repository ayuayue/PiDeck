// Deployment operator for this one authorized Worker/domain. Never prints credentials.
// Uses the local Wrangler OAuth login; does not read the credential file directly.
import { spawnSync } from 'node:child_process';

const ACCOUNT = '7a550f5222c5a06652bfa6d26ec40b95';
const ZONE = '88ab57a0f51bff27504f188ef1ae1c6e';
const HOST = 'pideck-relay.caoayu.eu.org';
const SERVICE = 'pideck-mobile-relay';
const OLD_SERVICE = 'pideck-relay';
const ROOT = `/accounts/${ACCOUNT}`;
const WORKER = `${ROOT}/workers/scripts/${SERVICE}`;
const mode = process.argv[2] || 'status';
if (!['status', 'preflight', 'bind'].includes(mode)) throw new Error('Expected status, preflight or bind.');

async function main() {
  const auth = spawnSync('npx --yes wrangler@4.173.1 auth token --json', {
    shell: true, encoding: 'utf8', windowsHide: true, timeout: 60000,
  });
  if (auth.status !== 0) throw new Error('Local Wrangler authentication failed; output withheld.');
  let token;
  try { token = JSON.parse(auth.stdout).token; } catch { throw new Error('Unexpected authentication output; withheld.'); }
  if (typeof token !== 'string' || !token) throw new Error('No usable local OAuth token.');
  async function api(path, method = 'GET', body) {
    const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30000), redirect: 'error',
    });
    const value = await response.json();
    if (!response.ok || !value.success) {
      // Only numeric codes are printed: upstream error messages could contain data.
      throw new Error(`Cloudflare ${method} request failed: HTTP ${response.status}; codes ${value.errors?.map(x => x.code).join(',') || 'unknown'}.`);
    }
    return value.result;
  }
  const domains = await api(`${ROOT}/workers/domains`);
  const target = domains.filter(x => x.hostname === HOST);
  const old = domains.filter(x => x.service === OLD_SERVICE).map(x => ({ hostname: x.hostname, service: x.service, enabled: x.enabled }));
  if (target.some(x => x.service !== SERVICE)) throw new Error('Target domain belongs to a different Worker; refusing any overwrite.');
  if (mode === 'status') {
    const scripts = await api(`${ROOT}/workers/scripts`);
    const deployments = await api(`${ROOT}/workers/scripts/${OLD_SERVICE}/deployments`);
    console.log(JSON.stringify({ checkedAt: new Date().toISOString(), hostname: HOST, target: target.map(x => ({ hostname: x.hostname, service: x.service, enabled: x.enabled, certId: x.cert_id })), oldDomains: old, services: scripts.filter(x => [OLD_SERVICE, SERVICE].includes(x.id)).map(x => ({ name: x.id, modified: x.modified_on })), oldDeployments: deployments.deployments?.map(x => ({ id: x.id, createdOn: x.created_on, versions: x.versions })) }, null, 2));
    return;
  }
  const origins = [{ hostname: HOST, zone_id: ZONE }];
  // The changeset endpoint computes differences; it does not bind a domain.
  const changes = await api(`${WORKER}/domains/changeset?replace_state=true`, 'POST', origins);
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), mode, changes }, null, 2));
  if (changes.conflicting?.length || changes.removed?.length || changes.updated?.some(x => x.modified)) {
    throw new Error('Domain preflight requires an existing resource change; stopped for owner review.');
  }
  if (mode === 'bind') {
    // Explicitly refuse overwriting any pre-existing DNS record or Worker origin.
    await api(`${WORKER}/domains/records`, 'PUT', {
      override_scope: false, override_existing_origin: false,
      override_existing_dns_record: false, origins,
    });
    const after = await api(`${ROOT}/workers/domains`);
    console.log(JSON.stringify({ bound: after.filter(x => x.hostname === HOST).map(x => ({ hostname: x.hostname, service: x.service, enabled: x.enabled, certId: x.cert_id })), oldDomainsAfter: after.filter(x => x.service === OLD_SERVICE).map(x => ({ hostname: x.hostname, service: x.service, enabled: x.enabled })) }, null, 2));
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
