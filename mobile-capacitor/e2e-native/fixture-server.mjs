/**
 * The update fixture HTTP server, shared by the acceptance run and its unit tests.
 *
 * It serves three things over plain HTTP on loopback (the short-lived HTTPS listener in
 * local-https.mjs proxies to it):
 *
 *   - `/health.txt` for readines probes,
 *   - static files under the fixture root (`/app/target.apk` and friends),
 *   - deliberately crafted 302s used to prove the download policy runs on every hop:
 *     a relative target that must be followed, a redirect to a second local host name that
 *     is in neither the certificate nor the allow-list, and an HTTPS -> HTTP downgrade.
 *
 * The adversarial redirects never point at an external site: the unlisted host resolves to
 * 10.0.2.2 inside the AVD, exactly like the allowed host, so the only thing that can stop the
 * download is the native policy itself.
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { resolve, sep } from "node:path";

export const HEALTH_PATH = "/health.txt";
export const HEALTH_BODY = "ok\n";
export const TARGET_PATH = "/app/target.apk";

export const REDIRECT_RELATIVE_PATH = "/app/redirect-relative.apk";
export const REDIRECT_UNLISTED_HOST_PATH = "/app/redirect-unlisted-host.apk";
export const REDIRECT_HTTP_DOWNGRADE_PATH = "/app/redirect-http-downgrade.apk";

/** Policy messages from UpdateDownloadPolicy.java; both sides compare them exactly. */
export const HTTP_DOWNGRADE_MESSAGE = "Update redirect must use HTTPS";
export function unlistedHostMessage(host) {
  return `Untrusted update host: ${host}`;
}

const TLS_OR_CERT_ERROR = /\bssl\b|\btls\b|handshake|pkix|certificat|trust anchor|hostname/i;

/**
 * Sort a plugin failure into the bucket the acceptance report claims.
 *
 * A plain `download-failed` is not enough evidence: a certificate the test build cannot verify
 * would also fail to download. Only a `download-failed` whose message is a policy string, with
 * no TLS wording in it, counts as the native policy rejecting the hop.
 */
export function classifyUpdateRejection({ code, message } = {}) {
  if (code !== "download-failed") return "not-policy";
  const text = String(message ?? "");
  // Exact policy strings come first on purpose: the local host name itself contains "sslip",
  // so a loose TLS keyword match would misclassify a policy rejection as a certificate error.
  if (text === HTTP_DOWNGRADE_MESSAGE) return "http-downgrade";
  if (/^Untrusted update host: .+$/.test(text)) return "unlisted-host";
  if (TLS_OR_CERT_ERROR.test(text)) return "tls-or-certificate";
  return "other-policy";
}

/**
 * The three redirects, all served by the fixture. `host` is the allowed source host; the
 * unlisted host must differ from it and must not appear in the generated certificate.
 */
export function redirectPlan({ host, unlistedHost, port = 443 } = {}) {
  if (!host) throw new Error("redirectPlan needs the allowed host");
  if (!unlistedHost) throw new Error("redirectPlan needs the unlisted host");
  if (host === unlistedHost) throw new Error("the unlisted redirect host must differ from the allowed host");
  const authority = port === 443 ? host : `${host}:${port}`;
  return [
    {
      path: REDIRECT_RELATIVE_PATH,
      status: 302,
      // Relative on purpose: the client must resolve it against the current HTTPS URL, and the
      // result is the allowed host again.
      location: "target.apk",
      kind: "relative-to-allowed-host",
    },
    {
      path: REDIRECT_UNLISTED_HOST_PATH,
      status: 302,
      location: `https://${unlistedHost}${TARGET_PATH}`,
      kind: "unlisted-host",
    },
    {
      path: REDIRECT_HTTP_DOWNGRADE_PATH,
      status: 302,
      location: `http://${authority}${TARGET_PATH}`,
      kind: "http-downgrade",
    },
  ];
}

export function createFixtureServer({ root, log = [], redirects = [] } = {}) {
  if (!root) throw new Error("createFixtureServer needs a root directory");
  const serverRoot = resolve(root);
  let redirectMap = new Map();

  function setRedirects(plan) {
    redirectMap = new Map((plan ?? []).map((entry) => [entry.path, entry]));
  }
  setRedirects(redirects);

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const host = req.headers.host ?? null;

    if (url.pathname === HEALTH_PATH) {
      log.push({ path: HEALTH_PATH, status: 200, bytes: Buffer.byteLength(HEALTH_BODY), host });
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Length": String(Buffer.byteLength(HEALTH_BODY)),
        "Cache-Control": "no-store",
      });
      res.end(HEALTH_BODY);
      return;
    }

    const redirect = redirectMap.get(url.pathname);
    if (redirect) {
      log.push({
        path: url.pathname,
        status: redirect.status,
        bytes: 0,
        host,
        location: redirect.location,
      });
      res.writeHead(redirect.status, {
        Location: redirect.location,
        "Content-Length": "0",
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }

    const file = resolve(serverRoot, `.${url.pathname}`);
    if (!file.startsWith(serverRoot + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { "Content-Length": "0" });
      res.end();
      return;
    }
    const entry = { path: url.pathname, status: 200, bytes: null, host };
    log.push(entry);
    const size = statSync(file).size;
    entry.bytes = size;
    res.writeHead(200, {
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Length": String(size),
      "Cache-Control": "no-store",
    });
    const stream = createReadStream(file);
    stream.on("error", () => {
      entry.status = 500;
      res.destroy();
    });
    stream.pipe(res);
  });

  return {
    server,
    redirects: () => [...redirectMap.values()],
    setRedirects,
    get port() {
      return server.address()?.port ?? null;
    },
    async listen({ port = 0, host = "127.0.0.1" } = {}) {
      await new Promise((resolveListen, rejectListen) => {
        const onError = (error) => rejectListen(error);
        server.once("error", onError);
        server.listen({ port, host }, () => {
          server.removeListener("error", onError);
          resolveListen();
        });
      });
      return server.address();
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolveClose) => server.close(() => resolveClose()));
    },
  };
}
