import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { mobileWebPlugin } from "../src/renderer/src/mobile/mobileWebPlugin";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

const mobileRoot = import.meta.dirname;
const repo = resolve(mobileRoot, "..");
const sharedModules = process.env.PIDECK_SHARED_NODE_MODULES ?? resolve(repo, "node_modules");

/** Resolve shared renderer packages with Vite's browser conditions, not Node's require conditions. */
function sharedDependencyResolver(): Plugin {
  return {
    name: "pideck-shared-dependencies",
    enforce: "pre",
    async resolveId(source, importer) {
      if (!importer || source.startsWith(".") || source.startsWith("/") || source.startsWith("\0") || source.includes(":")) return null;
      if (source.startsWith("@capacitor") || source.startsWith("@aparajita")) return null;
      if (source.startsWith("shiki/") || source.startsWith("@shikijs/")) {
        try {
          const { createRequire } = await import("node:module");
          return createRequire(resolve(mobileRoot, "package.json")).resolve(source);
        } catch {
          return null;
        }
      }
      return this.resolve(source, resolve(sharedModules, "..", "package.json"), { skipSelf: true });
    },
  };
}

export default defineConfig({
  root: resolve(mobileRoot, "src"),
  envDir: mobileRoot,
  plugins: [mobileWebPlugin(), sharedDependencyResolver(), react(), tailwindcss()],
  resolve: {
    alias: [
      { find: "tw-animate-css", replacement: resolve(sharedModules, "tw-animate-css/dist/tw-animate.css") },
      { find: /^tailwindcss$/, replacement: resolve(sharedModules, "tailwindcss/index.css") },
      { find: "streamdown/styles.css", replacement: resolve(sharedModules, "streamdown/styles.css") },
      { find: "@", replacement: resolve(repo, "src/renderer/src") },
      { find: "@renderer", replacement: resolve(repo, "src/renderer/src") },
      { find: "@shared", replacement: resolve(repo, "src/shared") },
      { find: /^shiki$/, replacement: resolve(repo, "src/renderer/src/shiki/bundle.ts") },
    ],
  },
  build: {
    outDir: resolve(mobileRoot, "dist"),
    emptyOutDir: true,
    reportCompressedSize: false,
  },
});
