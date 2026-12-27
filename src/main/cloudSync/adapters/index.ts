import type { BuiltinCloudProvider } from "../../../shared/types/cloudSync.ts";
import type { PiDeckCloudObjectStorage } from "../objectStorage.ts";
import { GithubGistObjectStorage } from "./GithubGistObjectStorage.ts";
import { GoogleDriveObjectStorage } from "./GoogleDriveObjectStorage.ts";
import { LocalFolderObjectStorage } from "./LocalFolderObjectStorage.ts";
import { OneDriveObjectStorage } from "./OneDriveObjectStorage.ts";

/**
 * Construct a provider adapter only after the caller has selected a built-in provider.
 * S3 / WebDAV 依赖（@aws-sdk/client-s3、@smithy/node-http-handler、webdav）体积大且多数
 * 用户不使用：静态 import 会在主进程启动时无条件 require（本机实测合计 ~130ms + 数十 MB
 * 堆/RSS）。这里改为动态 import，只有真正连接对应 provider 时才加载。
 */
export async function createCloudSyncObjectStorage(provider: BuiltinCloudProvider, config: unknown): Promise<PiDeckCloudObjectStorage> {
	switch (provider) {
		case "webdav": {
			const { WebDAVObjectStorage } = await import("./WebDAVObjectStorage.ts");
			return new WebDAVObjectStorage(config);
		}
		case "s3": {
			const { S3ObjectStorage } = await import("./S3ObjectStorage.ts");
			return new S3ObjectStorage(config);
		}
		case "github":
			return new GithubGistObjectStorage(config);
		case "local":
			return new LocalFolderObjectStorage(config);
		case "onedrive":
			return new OneDriveObjectStorage(config);
		case "google":
			return new GoogleDriveObjectStorage(config);
		default:
			throw new Error(`Cloud sync provider ${provider} is not implemented yet`);
	}
}

export { GithubGistObjectStorage } from "./GithubGistObjectStorage.ts";
export { GoogleDriveObjectStorage } from "./GoogleDriveObjectStorage.ts";
export { LocalFolderObjectStorage } from "./LocalFolderObjectStorage.ts";
export { OneDriveObjectStorage } from "./OneDriveObjectStorage.ts";
