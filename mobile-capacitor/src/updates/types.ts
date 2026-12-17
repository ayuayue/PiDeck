/**
 * Wire types shared by the update client, the native AppUpdater plugin and the release
 * manifest generator. Everything here is plain data so it can be unit-tested in Node.
 */

export type UpdatePlatform = "android" | "ios";

/** Release notes are either one plain string or a locale→text map. */
export type ReleaseNotes = string | Record<string, string>;

export interface AndroidRelease {
  versionName: string;
  versionCode: number;
  url: string;
  sha256: string;
  size: number;
  notes?: ReleaseNotes;
}

/** The only legal iOS update routes: a public App Store listing or a TestFlight build. */
export type IosUpdateRoute = "app-store" | "test-flight";

export interface IosRelease {
  versionName: string;
  build?: number;
  route: IosUpdateRoute;
  url: string;
  notes?: ReleaseNotes;
}

export interface UpdateManifest {
  schema: 1;
  appId: string;
  channel?: string;
  generatedAt?: string;
  android?: AndroidRelease;
  ios?: IosRelease;
}

/** A release this device may act on, normalised across platforms. */
export interface AvailableRelease {
  platform: UpdatePlatform;
  versionName: string;
  /** Android versionCode, or the iOS build number when the manifest provides one. */
  versionCode: number;
  url: string;
  /** Android only: pinned download size and digest. */
  sha256?: string;
  size?: number;
  /** iOS only. */
  route?: IosUpdateRoute;
  notes?: ReleaseNotes;
}

/** What the native side reports about the installed binary. */
export interface DeviceUpdateInfo {
  platform: UpdatePlatform;
  appId: string;
  versionName: string;
  versionCode: number;
  /** Android only: whether "install unknown apps" is granted for PiDeck. */
  installPackagesAllowed?: boolean;
}

/** The trusted, validated update source resolved from build config. */
export interface UpdateFeed {
  manifestUrl: string;
  /** Extra official mirrors. Absent means only `manifestUrl` (custom feeds stay single-URL). */
  manifestUrls?: readonly string[];
  trustedHosts: readonly string[];
}
