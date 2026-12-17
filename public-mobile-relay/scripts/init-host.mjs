#!/usr/bin/env node
// Create local host credentials and print only the public hostId and file path.

import { resolve } from "node:path";
import { createHostCredentials, saveHostCredentials } from "../src/node/credentials.mjs";

const args = process.argv.slice(2);
let out = "host-credentials.json";
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--out" && index + 1 < args.length) {
    out = args[index + 1];
    index += 1;
  } else {
    console.error("Usage: node scripts/init-host.mjs --out <path>");
    process.exit(2);
  }
}

try {
  const creds = createHostCredentials();
  const result = await saveHostCredentials(out, creds);
  console.log(JSON.stringify({ hostId: creds.hostId, credentialsFile: resolve(result.path) }));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
