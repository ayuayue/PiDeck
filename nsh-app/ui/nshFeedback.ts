const ISSUES_URL = "https://github.com/ayuayue/PiDeck/issues";

export const NSH_KNOWN_ISSUES_URL = `${ISSUES_URL}?q=${encodeURIComponent('is:issue is:open label:"app:nsh","app:shared"')}`;

export function nshFeedbackUrl(version: string | undefined, platform: string | undefined, osVersion?: string): string {
  // Only structured build/platform values can leave the app; never pass the environment object itself.
  const versionText = version && /^v?\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][\w.+-]{1,50})?$/.test(version) ? version : "unknown";
  const os = platform === "windows" || platform === "win32" ? "Windows"
    : platform === "macos" || platform === "darwin" ? "macOS"
      : platform === "linux" ? "Linux" : undefined;
  const release = osVersion && /^\d{1,6}(?:\.\d{1,6}){0,3}$/.test(osVersion) ? ` ${osVersion}` : "";
  const body = [
    "## Problem / 问题描述", "", "", "## Steps to reproduce / 复现步骤", "", "",
    "### PiDeck edition / PiDeck 版本系列", "", "PiDeck 1.x (NSH)", "",
    "## Environment", `- PiDeck ${versionText}`, "- Architecture: NSH",
    ...(os ? [`- OS: ${os}${release}`] : []),
  ].join("\n");
  return `${ISSUES_URL}/new?body=${encodeURIComponent(body)}`;
}
