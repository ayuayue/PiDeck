import type { ManifestRejection } from "./manifest";

/**
 * Mobile update copy lives here rather than in the app dictionaries: the component must work
 * in the standalone Capacitor shell and only needs three locales. Keep the three tables at
 * exactly the same keys - the update test asserts that.
 */
export type UpdateLocale = "zh-CN" | "zh-TW" | "en-US";

const zhCN = {
  title: "应用更新",
  checking: "正在检查更新…",
  checkNow: "检查更新",
  retry: "重试",
  upToDate: "已是最新版本",
  available: "发现新版本 {version}",
  compactUpdate: "更新",
  currentVersion: "当前版本 {version}（{code}）",
  autoDownload: "自动下载更新",
  autoDownloadHint: "检测到新版后自动下载并打开系统安装器，安装仍需你确认。",
  downloadInstall: "下载并安装",
  downloadingProgress: "已下载 {percent}%，{size} / {total}",
  installing: "已打开系统安装器",
  installHint: "请在系统安装器中确认安装；Android 可能要求允许 PiDeck 安装未知应用。",
  installPermission: "需要允许 PiDeck 安装未知应用才能更新。",
  openInstallSettings: "打开安装权限设置",
  openStore: "前往 App Store",
  storeOpened: "已打开 App Store",
  storeHint: "iOS 只能通过 App Store 或 TestFlight 更新。",
  releaseNotes: "更新说明",
  unpublished: "尚未发布移动版更新。",
  noSource: "未配置更新源，请从项目发布页手动获取新版本。",
  badSource: "更新源配置无效，已禁用应用内更新。",
  unreachable: "无法连接更新服务器，请稍后重试。",
  unsupported: "当前环境不支持应用内更新。",
  invalidManifest: "更新清单无效，已拒绝安装。",
  wrongApp: "该安装包不属于 PiDeck，已拒绝安装。",
  downloadFailed: "下载失败，请重试。",
  sizeMismatch: "安装包大小与清单不符，已拒绝安装。",
  checksumMismatch: "安装包校验失败，已拒绝安装。",
  signatureMismatch: "安装包签名与当前应用不一致，已拒绝安装。",
  versionMismatch: "安装包版本与清单不符，已拒绝安装。",
  notNewer: "该安装包不高于当前版本，已拒绝安装。",
  lastChecked: "上次检查：{time}",
  justNow: "刚刚",
};

export type UpdateCopyKey = keyof typeof zhCN;

/** Every locale table must answer all of these; the update test walks the list. */
export const UPDATE_COPY_KEYS = Object.keys(zhCN) as UpdateCopyKey[];

const zhTW: Record<UpdateCopyKey, string> = {
  title: "應用程式更新",
  checking: "正在檢查更新…",
  checkNow: "檢查更新",
  retry: "重試",
  upToDate: "已是最新版本",
  available: "發現新版本 {version}",
  compactUpdate: "更新",
  currentVersion: "目前版本 {version}（{code}）",
  autoDownload: "自動下載更新",
  autoDownloadHint: "偵測到新版後自動下載並開啟系統安裝器，安裝仍需你確認。",
  downloadInstall: "下載並安裝",
  downloadingProgress: "已下載 {percent}%，{size} / {total}",
  installing: "已開啟系統安裝器",
  installHint: "請在系統安裝器中確認安裝；Android 可能要求允許 PiDeck 安裝未知應用程式。",
  installPermission: "需要允許 PiDeck 安裝未知應用程式才能更新。",
  openInstallSettings: "開啟安裝權限設定",
  openStore: "前往 App Store",
  storeOpened: "已開啟 App Store",
  storeHint: "iOS 只能透過 App Store 或 TestFlight 更新。",
  releaseNotes: "更新說明",
  unpublished: "尚未發布行動版更新。",
  noSource: "未設定更新來源，請從專案發布頁手動取得新版本。",
  badSource: "更新來源設定無效，已停用應用程式內更新。",
  unreachable: "無法連線更新伺服器，請稍後重試。",
  unsupported: "目前環境不支援應用程式內更新。",
  invalidManifest: "更新清單無效，已拒絕安裝。",
  wrongApp: "該安裝檔不屬於 PiDeck，已拒絕安裝。",
  downloadFailed: "下載失敗，請重試。",
  sizeMismatch: "安裝檔大小與清單不符，已拒絕安裝。",
  checksumMismatch: "安裝檔驗證失敗，已拒絕安裝。",
  signatureMismatch: "安裝檔簽章與目前應用程式不一致，已拒絕安裝。",
  versionMismatch: "安裝檔版本與清單不符，已拒絕安裝。",
  notNewer: "該安裝檔不高於目前版本，已拒絕安裝。",
  lastChecked: "上次檢查：{time}",
  justNow: "剛剛",
};

const enUS: Record<UpdateCopyKey, string> = {
  title: "App updates",
  checking: "Checking for updates…",
  checkNow: "Check for updates",
  retry: "Retry",
  upToDate: "You're up to date",
  available: "Version {version} is available",
  compactUpdate: "Update",
  currentVersion: "Version {version} ({code})",
  autoDownload: "Download updates automatically",
  autoDownloadHint:
    "New versions are downloaded and handed to the system installer, which still asks you to confirm.",
  downloadInstall: "Download and install",
  downloadingProgress: "{percent}% downloaded, {size} of {total}",
  installing: "System installer opened",
  installHint:
    "Confirm the install in the system installer. Android may ask you to allow PiDeck to install unknown apps.",
  installPermission: "Allow PiDeck to install unknown apps to update.",
  openInstallSettings: "Open install permission settings",
  openStore: "Open App Store",
  storeOpened: "App Store opened",
  storeHint: "On iOS updates are delivered through the App Store or TestFlight.",
  releaseNotes: "What's new",
  unpublished: "No mobile release has been published yet.",
  noSource: "No update source is configured. Get the new version from the project's releases page.",
  badSource: "The update source is misconfigured, so in-app updates are disabled.",
  unreachable: "Can't reach the update server. Try again later.",
  unsupported: "In-app updates aren't available in this environment.",
  invalidManifest: "The update manifest is invalid, so the install was refused.",
  wrongApp: "That package belongs to another app, so the install was refused.",
  downloadFailed: "The download failed. Try again.",
  sizeMismatch: "The package size doesn't match the manifest, so the install was refused.",
  checksumMismatch: "The package failed checksum verification, so the install was refused.",
  signatureMismatch: "The package isn't signed like the installed app, so the install was refused.",
  versionMismatch: "The package version doesn't match the manifest, so the install was refused.",
  notNewer: "That package is not newer than the installed version, so the install was refused.",
  lastChecked: "Last checked: {time}",
  justNow: "just now",
};

const TABLES: Record<UpdateLocale, Record<UpdateCopyKey, string>> = {
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  "en-US": enUS,
};

/**
 * The shell already sets `<html lang>` from the app locale before rendering, so the document
 * language wins; the navigator language is only a fallback for tests or odd shells.
 */
export function detectUpdateLocale(
  documentLang?: string | null,
  navigatorLang?: string | null,
): UpdateLocale {
  for (const candidate of [documentLang, navigatorLang]) {
    const normalized = (candidate ?? "").trim().replace(/_/g, "-").toLowerCase();
    if (!normalized) continue;
    if (normalized.startsWith("zh")) {
      return /(hant|tw|hk|mo)/.test(normalized) ? "zh-TW" : "zh-CN";
    }
    if (normalized.startsWith("en")) return "en-US";
  }
  return "en-US";
}

export type UpdateCopy = (key: UpdateCopyKey, params?: Record<string, string | number>) => string;

export function updateCopy(locale: UpdateLocale): UpdateCopy {
  const table = TABLES[locale] ?? TABLES["en-US"];
  return (key, params) => {
    const template = table[key] ?? TABLES["en-US"][key] ?? key;
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (match, name: string) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
    );
  };
}

/** Map any failure code (manifest rejection or native rejection) to user-facing copy. */
const ERROR_COPY: Record<string, UpdateCopyKey> = {
  schema: "invalidManifest",
  "app-id": "wrongApp",
  "no-release": "unpublished",
  url: "invalidManifest",
  sha256: "invalidManifest",
  size: "invalidManifest",
  version: "notNewer",
  downgrade: "notNewer",
  "unsupported-platform": "unsupported",
  "download-failed": "downloadFailed",
  "download-size": "sizeMismatch",
  "download-checksum": "checksumMismatch",
  "apk-unreadable": "invalidManifest",
  "package-mismatch": "wrongApp",
  "version-not-newer": "notNewer",
  "signature-mismatch": "signatureMismatch",
  "version-mismatch": "versionMismatch",
  "install-permission": "installPermission",
  "install-failed": "downloadFailed",
  "store-url": "invalidManifest",
  "store-open-failed": "unreachable",
  unreachable: "unreachable",
  "bad-source": "badSource",
};

export function updateErrorCopyKey(code: string | undefined): UpdateCopyKey {
  return (code && ERROR_COPY[code]) || "downloadFailed";
}

/** Re-exported for the component's manifest-rejection branch without importing manifest types. */
export type UpdateRejection = ManifestRejection;
