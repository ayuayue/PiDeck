// Test helpers: real `wrangler dev --local` workerd process control and raw HTTP/WS helpers.

import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wranglerBin = resolve(projectRoot, "node_modules/wrangler/bin/wrangler.js");

export function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address.port;
      server.close(() => resolvePort(port));
    });
  });
}

export async function startRelay({ persistDir, vars = {} }) {
  const port = await freePort();
  const inspectorPort = await freePort();
  const args = [
    wranglerBin,
    "dev",
    "--local",
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--inspector-port",
    String(inspectorPort),
    "--persist-to",
    persistDir,
    "--show-interactive-dev-session=false",
    "--log-level",
    "error",
  ];
  for (const [key, value] of Object.entries(vars)) args.push("--var", `${key}:${value}`);
  const child = spawn(process.execPath, args, {
    cwd: projectRoot,
    env: {
      ...process.env,
      CI: "1",
      WRANGLER_SEND_METRICS: "false",
      FORCE_COLOR: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let logs = "";
  child.stdout.on("data", (data) => {
    logs += data.toString();
  });
  child.stderr.on("data", (data) => {
    logs += data.toString();
  });
  let exited = false;
  let exitInfo = null;
  child.on("exit", (code, signal) => {
    exited = true;
    exitInfo = { code, signal };
  });
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 45_000;
  for (;;) {
    if (exited) {
      throw new Error(`wrangler dev exited before ready (${JSON.stringify(exitInfo)}):\n${logs}`);
    }
    if (Date.now() > deadline) {
      await stopProcess(child);
      throw new Error(`wrangler dev did not become ready in time:\n${logs}`);
    }
    try {
      const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(1000) });
      if (response.status === 200) {
        await response.arrayBuffer();
        break;
      }
    } catch {}
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
  }
  return {
    origin,
    port,
    child,
    getLogs: () => logs,
    stop: async () => stopProcess(child),
  };
}

export function stopProcess(child) {
  return new Promise((resolveStop) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolveStop();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolveStop();
    };
    child.once("exit", finish);
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      killer.once("exit", () => setTimeout(finish, 300));
    } else {
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 1000);
    }
    setTimeout(finish, 5000);
  });
}

export function rawHttp(origin, { method = "GET", path = "/", headers = {}, body = null }) {
  const url = new URL(origin);
  return new Promise((resolveResponse, reject) => {
    const req = http.request(
      {
        host: url.hostname,
        port: url.port,
        method,
        path,
        headers,
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          resolveResponse({
            status: res.statusCode,
            headers: res.headers,
            text: buffer.toString("utf8"),
            buffer,
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

export async function waitFor(predicate, timeoutMs = 3000, intervalMs = 20) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolveDelay) => setTimeout(resolveDelay, intervalMs));
  }
}
