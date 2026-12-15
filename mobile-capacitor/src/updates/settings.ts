/** Auto-download preference. The user opts in; the default stays off. */
const AUTO_DOWNLOAD_KEY = "pideck.mobile.updates.autoDownload";

export function readAutoDownload(): boolean {
  try {
    return window.localStorage.getItem(AUTO_DOWNLOAD_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeAutoDownload(value: boolean): void {
  try {
    window.localStorage.setItem(AUTO_DOWNLOAD_KEY, value ? "1" : "0");
  } catch {
    // A blocked storage API must not break the update flow; the toggle just won't persist.
  }
}
