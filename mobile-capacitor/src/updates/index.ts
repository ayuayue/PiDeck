export { UpdateControl } from "./UpdateControl";
export type { UpdateControlProps } from "./UpdateControl";
export { buildUpdateFeed, DEFAULT_TRUSTED_HOSTS, DEFAULT_UPDATE_MANIFEST } from "./config";
export { checkForUpdate } from "./client";
export type { CheckForUpdateOptions, CheckOutcome } from "./client";
export type {
  AvailableRelease,
  DeviceUpdateInfo,
  IosUpdateRoute,
  UpdateFeed,
  UpdateManifest,
  UpdatePlatform,
} from "./types";
