import { StrictMode, createElement } from "react";
import { createRoot } from "react-dom/client";
import "@renderer/styles.css";
import "@renderer/web/web.css";
import { resolveLocale, setI18nLocale } from "@renderer/i18n";
import { bootstrapWebTheme } from "@renderer/web/webTheme";

/** Compile the shared UI without pretending the browser transport supports device authentication. */
async function start(): Promise<void> {
  // Native device pairing requires the shared service in pairing.ts. Until that
  // integration lands, fail before WebChat mounts or sends unauthenticated calls.
  if (import.meta.env.VITE_PIDECK_WEB_PREVIEW !== "1") {
    throw new Error("Native mobile service integration is pending. This build is a shell validation candidate, not a connected mobile client.");
  }
  const { WebChatApp } = await import("@renderer/web/WebChatApp");
  const initialLocale = resolveLocale("system");
  setI18nLocale(initialLocale);
  document.documentElement.lang = initialLocale === "pseudo" ? "en-US" : initialLocale;
  bootstrapWebTheme();
  const root = document.getElementById("root");
  if (!root) throw new Error("Missing application root.");
  createRoot(root).render(createElement(StrictMode, null, createElement(WebChatApp)));
}

void start().catch((error: unknown) => {
  const root = document.getElementById("root");
  if (root) root.textContent = error instanceof Error ? error.message : "PiDeck Mobile could not start.";
});
