/**
 * Local HTTPS source for the Android updater acceptance run.
 *
 * Cloudflare quick tunnels are rate limited (HTTP 429), so a run that only needs a real TLS
 * handshake on the device can serve the fixture itself:
 *
 *   - one short-lived HTTPS listener on 127.0.0.1:443 of this machine (the AVD's 10.0.2.2 is
 *     an alias for the host's loopback interface, so a loopback-only bind is all the device
 *     needs; nothing is exposed on a LAN interface and 0.0.0.0 is refused),
 *   - the host name `10-0-2-2.sslip.io`, which sslip.io resolves to 10.0.2.2, so the device
 *     connects to the default port 443 with a name a certificate can actually carry,
 *   - a second name, `10.0.2.2.sslip.io`, that also resolves to 10.0.2.2 inside an AVD but is
 *     in neither the certificate nor the compiled-in allow-list. A redirect to it must be
 *     refused by the native policy before a socket is opened.
 *   - a throw-away CA + leaf generated in the run's workspace/tmp, valid for two days, never
 *     installed into the system store.
 *
 * The Android side trusts that CA only through a debug-source-set network security config that
 * the acceptance script writes temporarily and PathSnapshot restores byte for byte. Nothing in
 * `src/main` or a release source set is touched.
 *
 * The listener is never reused, replaced or killed: if 443 is already serving, startLocalHttps
 * rejects immediately with a LocalHttpsPortError before any source file is rewritten.
 */
import { spawnSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect } from "node:net";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Host the AVD resolves to its own 10.0.2.2 alias (the host machine) through sslip.io. */
export const LOCAL_HTTPS_HOST = "10-0-2-2.sslip.io";
/**
 * Inside an AVD, 10.0.2.2 is the host loopback. The listener binds that loopback address only:
 * a wildcard bind would expose the test CA and fixture to the whole LAN for no benefit.
 */
export const LOOPBACK_BIND_ADDRESS = "127.0.0.1";
/** The updater policy accepts HTTPS on the default port only, so the listener uses it too. */
export const LOCAL_HTTPS_PORT = 443;
/**
 * A second name that also maps to 10.0.2.2 inside an AVD, but appears in neither the generated
 * certificate nor the hosts compiled into a test build. The acceptance run points an adversarial
 * 302 here: the native policy must refuse it before any TLS connection, so the failure is a
 * policy rejection and not a certificate-name error.
 */
export const LOCAL_HTTPS_UNLISTED_HOST = "10.0.2.2.sslip.io";

const HOST_PATTERN = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;

export function findOpenssl() {
  const candidates = [
    process.env.OPENSSL,
    "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
    "C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",
    "/usr/bin/openssl",
    "/usr/local/bin/openssl",
    "openssl",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.includes("/") || candidate.includes("\\")) {
      if (!existsSync(candidate)) continue;
    }
    const result = spawnSync(candidate, ["version"], { encoding: "utf8" });
    if (result.status === 0 && /^OpenSSL\s/i.test(result.stdout ?? "")) {
      return { path: candidate, version: (result.stdout ?? "").trim() };
    }
  }
  return null;
}

function openssl(opensslPath, args, cwd) {
  const result = spawnSync(opensslPath, args, { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `openssl ${args[0]} exited ${result.status}: ${(result.stderr ?? "").trim().slice(0, 400)}`,
    );
  }
  return result.stdout ?? "";
}

/**
 * Generate a test CA and a server certificate whose SAN is exactly `host`.
 * Everything stays under `dir`; the caller deletes `dir` when the run ends.
 */
export function generateTestCertificate({ dir, host = LOCAL_HTTPS_HOST, days = 2 }) {
  if (!HOST_PATTERN.test(host)) throw new Error(`unusable certificate host name: ${host}`);
  const opensslPath = findOpenssl();
  if (!opensslPath) {
    throw new Error("openssl not found; set OPENSSL=<path to openssl> to run --local-https");
  }
  mkdirSync(dir, { recursive: true });
  const paths = {
    dir,
    caKey: join(dir, "local-https-ca-key.pem"),
    caCert: join(dir, "local-https-ca.pem"),
    serverKey: join(dir, "local-https-server-key.pem"),
    serverCsr: join(dir, "local-https-server.csr"),
    serverCert: join(dir, "local-https-server.pem"),
    extFile: join(dir, "local-https-server.ext"),
    serial: join(dir, "local-https-ca.srl"),
  };

  openssl(opensslPath.path, [
    "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", String(days),
    "-keyout", paths.caKey,
    "-out", paths.caCert,
    "-subj", "/CN=PiDeck local updater test CA/O=PiDeck Test/C=US",
    "-addext", "basicConstraints=critical,CA:TRUE",
    "-addext", "keyUsage=critical,keyCertSign,cRLSign",
  ], dir);

  openssl(opensslPath.path, [
    "req", "-new", "-newkey", "rsa:2048", "-sha256", "-nodes",
    "-keyout", paths.serverKey,
    "-out", paths.serverCsr,
    "-subj", `/CN=${host}/O=PiDeck Test/C=US`,
  ], dir);

  writeFileSync(
    paths.extFile,
    [
      "basicConstraints=critical,CA:FALSE",
      "keyUsage=critical,digitalSignature,keyEncipherment",
      "extendedKeyUsage=serverAuth",
      `subjectAltName=DNS:${host}`,
      "",
    ].join("\n"),
  );
  openssl(opensslPath.path, [
    "x509", "-req", "-sha256", "-days", String(days),
    "-in", paths.serverCsr,
    "-CA", paths.caCert,
    "-CAkey", paths.caKey,
    "-CAcreateserial",
    "-CAserial", paths.serial,
    "-extfile", paths.extFile,
    "-out", paths.serverCert,
  ], dir);

  const sanText = openssl(opensslPath.path, [
    "x509", "-in", paths.serverCert, "-noout", "-ext", "subjectAltName",
  ], dir).trim();
  if (!new RegExp(`DNS:${host.replace(/[.]/g, "\\.")}(?:,|\\s|$)`).test(sanText.replace(/\s+/g, " "))) {
    throw new Error(`generated certificate SAN does not list ${host}: ${sanText}`);
  }
  const verified = spawnSync(
    opensslPath.path,
    ["verify", "-CAfile", paths.caCert, paths.serverCert],
    { cwd: dir, encoding: "utf8" },
  );
  if (verified.status !== 0) {
    throw new Error(
      `generated server certificate does not chain to the test CA: ${(verified.stderr ?? "").trim()}`,
    );
  }

  // Only the private keys are secrets; the run reports their absence after cleanup.
  const caPemBytes = readFileSync(paths.caCert);
  const serverPemBytes = readFileSync(paths.serverCert);
  return {
    dir,
    host,
    openssl: opensslPath.path,
    san: sanText.replace(/\s+/g, " ").replace("X509v3 Subject Alternative Name: ", "").trim(),
    caCertPath: paths.caCert,
    caKeyPath: paths.caKey,
    serverCertPath: paths.serverCert,
    serverKeyPath: paths.serverKey,
    caPem: caPemBytes.toString("utf8"),
    caCertSha256: createHash("sha256").update(caPemBytes).digest("hex"),
    serverCertPem: serverPemBytes.toString("utf8"),
    serverCertSha256: createHash("sha256").update(serverPemBytes).digest("hex"),
    serverKeyPem: readFileSync(paths.serverKey, "utf8"),
  };
}

export function removeTestCertificate(certificate) {
  if (!certificate?.dir) return;
  rmSync(certificate.dir, { recursive: true, force: true });
  if (existsSync(certificate.caKeyPath)) {
    throw new Error(`test CA private key still present: ${certificate.caKeyPath}`);
  }
}

export class LocalHttpsBindError extends Error {
  constructor(expected, actual) {
    super(
      `local HTTPS listener bound ${actual?.address ?? "(none)"}:${actual?.port ?? "?"} ` +
        `instead of ${expected}; refusing a wildcard or non-loopback bind`,
    );
    this.name = "LocalHttpsBindError";
    this.expected = expected;
    this.actual = actual ? { address: actual.address, port: actual.port, family: actual.family } : null;
  }
}

export class LocalHttpsPortError extends Error {
  constructor(port, cause) {
    const detail = cause?.message ?? cause?.code ?? "listen failed";
    super(
      `local HTTPS port ${port} is already in use (${detail}); ` +
        "refusing to share, replace or kill an existing listener",
    );
    this.name = "LocalHttpsPortError";
    this.code = cause?.code ?? "EADDRINUSE";
    this.port = port;
  }
}

/**
 * Windows accepts a second bind on a port that is already listening (libuv sets
 * SO_REUSEADDR there, and Node's `exclusive` only affects cluster handle sharing), so a
 * successful bind does not prove the port was free. Ask the port first.
 */
export function probeExistingListener(port, { host = "127.0.0.1", timeoutMs = 2000 } = {}) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    let settled = false;
    const finish = (taken, reason) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ taken, reason });
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true, "an existing listener accepted a connection"));
    socket.once("timeout", () => finish(false, "no listener answered before the timeout"));
    socket.once("error", (error) => finish(false, error?.code ?? "connect failed"));
  });
}

/**
 * Start the short-lived HTTPS listener that forwards every request to the fixture HTTP server.
 * Resolves only once the socket is bound and verified, so a taken port fails the run
 * immediately and the existing listener is neither reused nor killed.
 */
export async function startLocalHttps({
  targetPort,
  port = LOCAL_HTTPS_PORT,
  host = LOCAL_HTTPS_HOST,
  bindAddress = LOOPBACK_BIND_ADDRESS,
  certificate,
  requestLog = null,
  listenTimeoutMs = 10000,
}) {
  if (!certificate) throw new Error("startLocalHttps needs a generated certificate");
  if (bindAddress !== LOOPBACK_BIND_ADDRESS) {
    throw new Error(
      `startLocalHttps must bind ${LOOPBACK_BIND_ADDRESS} (the AVD's 10.0.2.2 alias for the ` +
        `host loopback); refusing to bind ${bindAddress}`,
    );
  }
  // Port 0 asks the kernel for a free port, which no other listener can already own; tests use
  // it so they never collide with a real run or with each other.
  if (port !== 0) {
    const existing = await probeExistingListener(port);
    if (existing.taken) {
      throw new LocalHttpsPortError(port, { code: "EADDRINUSE", message: existing.reason });
    }
  }
  const server = createHttpsServer(
    { key: certificate.serverKeyPem, cert: certificate.serverCertPem },
    (req, res) => {
      const entry = {
        via: "https",
        host: req.headers.host ?? null,
        path: req.url ?? "/",
        status: null,
        bytes: null,
      };
      if (requestLog) requestLog.push(entry);
      const upstream = httpRequest(
        {
          host: "127.0.0.1",
          port: targetPort,
          method: req.method,
          path: req.url,
          headers: req.headers,
        },
        (upstreamRes) => {
          entry.status = upstreamRes.statusCode ?? null;
          const headers = { ...upstreamRes.headers };
          res.writeHead(upstreamRes.statusCode ?? 502, headers);
          let bytes = 0;
          upstreamRes.on("data", (chunk) => {
            bytes += chunk.length;
          });
          upstreamRes.on("end", () => {
            entry.bytes = bytes;
          });
          upstreamRes.pipe(res);
        },
      );
      upstream.on("error", (error) => {
        entry.status = 502;
        entry.error = String(error?.message ?? error);
        if (!res.headersSent) {
          res.writeHead(502, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
        }
        res.end("upstream error");
      });
      req.pipe(upstream);
    },
  );

  await new Promise((resolveListen, rejectListen) => {
    const timer = setTimeout(() => {
      rejectListen(new LocalHttpsPortError(port, { code: "ETIMEDOUT" }));
    }, listenTimeoutMs);
    const settle = (fn, value) => {
      clearTimeout(timer);
      server.removeAllListeners("error");
      fn(value);
    };
    server.once("error", (error) => {
      // Nothing is listening on our behalf: drop the socket and fail this run. The existing
      // listener keeps its port; cleanup re-verifies that below.
      server.close(() => undefined);
      settle(rejectListen, new LocalHttpsPortError(port, error));
    });
    // `exclusive` keeps the cluster module from sharing this handle; the free-port check
    // above is what actually detects an existing listener on Windows.
    server.listen({ port, host: bindAddress, exclusive: true }, () => {
      settle(resolveListen);
    });
  });

  // Assert the real socket address instead of trusting the bind request: a wildcard bind would
  // still serve the device, but would also expose the throw-away CA to every interface.
  const address = server.address();
  if (!address || address.address !== LOOPBACK_BIND_ADDRESS) {
    await new Promise((resolveClose) => server.close(() => resolveClose()));
    throw new LocalHttpsBindError(LOOPBACK_BIND_ADDRESS, address);
  }
  const authority = address.port === LOCAL_HTTPS_PORT ? host : `${host}:${address.port}`;
  return {
    url: `https://${authority}`,
    host,
    port: address.port,
    bindAddress: address.address,
    certificate,
    server,
    bound: { address: address.address, port: address.port, family: address.family },
    async close() {
      await new Promise((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

/** Debug source set only: manifest fragment + network security config + the test CA. */
export function renderDebugManifest() {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
    "    <application android:networkSecurityConfig=\"@xml/network_security_config\" />",
    "</manifest>",
    "",
  ].join("\n");
}

/**
 * Trust the test CA for one host name and nothing else. The base config keeps the system
 * store, so the debug build behaves like production for every other origin.
 */
export function renderNetworkSecurityConfig(host = LOCAL_HTTPS_HOST) {
  if (!HOST_PATTERN.test(host)) throw new Error(`unusable network security host: ${host}`);
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<network-security-config>",
    "    <base-config cleartextTrafficPermitted=\"false\">",
    "        <trust-anchors>",
    '            <certificates src="system" />',
    "        </trust-anchors>",
    "    </base-config>",
    "    <domain-config cleartextTrafficPermitted=\"false\">",
    `        <domain includeSubdomains="false">${host}</domain>`,
    "        <trust-anchors>",
    '            <certificates src="system" />',
    '            <certificates src="@raw/pideck_local_https_ca" />',
    "        </trust-anchors>",
    "    </domain-config>",
    "</network-security-config>",
    "",
  ].join("\n");
}

/**
 * Write the temporary debug-only trust anchors under `androidAppDir/src/debug`.
 * Returns the written paths; the caller snapshots the whole directory beforehand so the
 * original tree (usually: no debug source set at all) comes back byte for byte.
 */
export function installDebugTrust({ androidAppDir, caPem, host = LOCAL_HTTPS_HOST }) {
  const debugRoot = join(androidAppDir, "src", "debug");
  const paths = {
    debugRoot,
    manifest: join(debugRoot, "AndroidManifest.xml"),
    networkSecurityConfig: join(debugRoot, "res", "xml", "network_security_config.xml"),
    caCert: join(debugRoot, "res", "raw", "pideck_local_https_ca.pem"),
  };
  mkdirSync(join(debugRoot, "res", "xml"), { recursive: true });
  mkdirSync(join(debugRoot, "res", "raw"), { recursive: true });
  writeFileSync(paths.manifest, renderDebugManifest());
  writeFileSync(paths.networkSecurityConfig, renderNetworkSecurityConfig(host));
  writeFileSync(paths.caCert, caPem);
  return paths;
}

/** The debug source set must never be mistaken for a release-time trust expansion. */
export function debugTrustFilesAreDebugOnly(androidAppDir) {
  const debugManifest = join(androidAppDir, "src", "debug", "AndroidManifest.xml");
  const debugConfig = join(
    androidAppDir,
    "src",
    "debug",
    "res",
    "xml",
    "network_security_config.xml",
  );
  const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  const manifestText = read(debugManifest);
  const configText = read(debugConfig);
  return {
    debugManifestReferencesConfig:
      /android:networkSecurityConfig="@xml\/network_security_config"/.test(manifestText),
    debugConfigTrustsCa:
      new RegExp(`<domain[^>]*>${LOCAL_HTTPS_HOST.replace(/[.]/g, "\\.")}</domain>`).test(configText) &&
      /<certificates src="@raw\/pideck_local_https_ca"\s*\/>/.test(configText) &&
      /<certificates src="system"\s*\/>/.test(configText),
    mainManifestHasNetworkSecurityConfig: /networkSecurityConfig/.test(
      read(join(androidAppDir, "src", "main", "AndroidManifest.xml")),
    ),
    releaseSourceSetExists: existsSync(join(androidAppDir, "src", "release")),
  };
}
