import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const mobile = path.resolve(root, "mobile-capacitor");
const outDir = process.env.PIDECK_CI_OUT || path.join(here, "dist");

// CI-only entry: imports the real mobile pairing module, never part of mobile-capacitor/dist.
export default {
  root: here,
  base: "./",
  publicDir: false,
  cacheDir: path.join(here, ".vite-cache"),
  resolve: {
    alias: {
      "@renderer": path.resolve(root, "src/renderer/src"),
      "@shared": path.resolve(root, "src/shared"),
      "@capacitor/core": path.resolve(mobile, "node_modules/@capacitor/core"),
      "@capacitor/app": path.resolve(mobile, "node_modules/@capacitor/app"),
      "@capacitor-mlkit/barcode-scanning": path.resolve(mobile, "node_modules/@capacitor-mlkit/barcode-scanning"),
      "@aparajita/capacitor-secure-storage": path.resolve(mobile, "node_modules/@aparajita/capacitor-secure-storage"),
    },
  },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir,
    emptyOutDir: true,
    target: "safari16",
    sourcemap: false,
    minify: false,
    rollupOptions: { input: path.join(here, "index.html") },
  },
};
