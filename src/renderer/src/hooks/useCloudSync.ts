import { useCallback, useEffect, useRef, useState } from "react";
import { useAtom } from "jotai";
import { desktopApi } from "../desktopApi";
import { cloudSyncStateAtom, cloudSyncTreeAtom } from "../atoms/cloudSyncAtoms";
import type { CloudSyncImportInput, CloudSyncProviderConfigInput, CloudSyncSelectionUpdate } from "../../../shared/types";

/**
 * 云同步状态/操作 Hook（渲染层唯一入口）。
 * 密码、派生 key、Provider 凭据永远只在主进程；这里只发操作意图并消费状态快照。
 */
export function useCloudSync() {
	const [state, setState] = useAtom(cloudSyncStateAtom);
	const [tree, setTree] = useAtom(cloudSyncTreeAtom);
	const [actionBusy, setActionBusy] = useState<ReadonlySet<string>>(new Set());
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let disposed = false;
		const refresh = async () => {
			try {
				const snapshot = await desktopApi.cloudSync.getState();
				if (!disposed) setState(snapshot);
			} catch {
				// 主进程不可用时保持原子初值；preload 缺失场景已在桌面 API 层兜底。
			}
		};
		void refresh();
		const unsubscribe = desktopApi.cloudSync.onStateChanged((snapshot) => {
			if (!disposed) setState(snapshot);
		});
		return () => {
			disposed = true;
			unsubscribe();
		};
	}, [setState]);

	const pendingCounts = useRef(new Map<string, number>());
	const run = useCallback(async <T>(action: () => Promise<T>, key?: string, rethrow = false): Promise<T | undefined> => {
		if (key) {
			pendingCounts.current.set(key, (pendingCounts.current.get(key) ?? 0) + 1);
			setActionBusy(new Set(pendingCounts.current.keys()));
		}
		setError(null);
		try {
			return await action();
		} catch (caught) {
			setError(caught instanceof Error ? caught.message : String(caught));
			if (rethrow) throw caught;
			return undefined;
		} finally {
			if (key) {
				const count = (pendingCounts.current.get(key) ?? 1) - 1;
				if (count > 0) pendingCounts.current.set(key, count);
				else pendingCounts.current.delete(key);
				setActionBusy(new Set(pendingCounts.current.keys()));
			}
		}
	}, []);

	const scan = useCallback(async () => {
		const next = await run(() => desktopApi.cloudSync.scan(), "scan");
		if (next) setTree(next);
		return next;
	}, [run, setTree]);

	const updateSelection = useCallback(
		async (update: CloudSyncSelectionUpdate) => {
			const next = await run(() => desktopApi.cloudSync.updateSelection(update), "selection");
			if (next) setTree(next);
			return next;
		},
		[run, setTree],
	);

	return {
		state,
		tree,
		actionBusy,
		error,
		setupMasterKey: (password: string) => run(() => desktopApi.cloudSync.setupMasterKey(password)),
		unlock: (password: string) => run(() => desktopApi.cloudSync.unlock(password)),
		lock: () => run(() => desktopApi.cloudSync.lock()),
		changePassword: (oldPassword: string, newPassword: string) => run(() => desktopApi.cloudSync.changePassword(oldPassword, newPassword)),
		// 仅卡片显式选择抛错；其他消费者继续得到原有的 undefined 失败结果，disconnect 成功仍为 void。
		configureProvider: (input: CloudSyncProviderConfigInput, options?: { throwOnError?: boolean }) => run(() => desktopApi.cloudSync.configureProvider(input), `provider:${input.provider}:primary`, options?.throwOnError),
		disconnectProvider: (provider: string, options?: { throwOnError?: boolean }) => run(() => desktopApi.cloudSync.disconnectProvider(provider), `provider:${provider}:disconnect`, options?.throwOnError),
		connect: (provider: string, options?: { throwOnError?: boolean }) => run(() => desktopApi.cloudSync.connect(provider), `provider:${provider}:reconnect`, options?.throwOnError),
		githubDeviceStart: (clientId: string) => run(() => desktopApi.cloudSync.githubDeviceStart(clientId), "provider:github:primary", true),
		githubDevicePoll: () => run(() => desktopApi.cloudSync.githubDevicePoll()),
		scan,
		updateSelection,
		syncNow: (allowShrink?: boolean) => run(() => desktopApi.cloudSync.syncNow({ allowShrink }), "syncNow"),
		resolveConflicts: (resolutions: Array<{ id: string; choice: "local" | "remote" }>) => run(() => desktopApi.cloudSync.resolveConflicts(resolutions), "resolveConflicts"),
		restoreExtensions: () => run(() => desktopApi.cloudSync.restoreExtensions(), "restoreExtensions"),
		setAutoSync: (enabled: boolean, intervalMinutes?: number) => run(() => desktopApi.cloudSync.setAutoSync(enabled, intervalMinutes)),
		setStrategy: (strategy: string) => run(() => desktopApi.cloudSync.setStrategy(strategy)),
		exportBackup: (options?: { outputPath?: string; title?: string }) => run(() => desktopApi.cloudSync.exportBackup(options), "exportBackup"),
		importBackup: (input: CloudSyncImportInput) => run(() => desktopApi.cloudSync.importBackup(input), "importBackup"),
		oneDriveStart: (clientId: string) => run(() => desktopApi.cloudSync.oneDriveStart(clientId), "provider:onedrive:primary", true),
		oneDrivePoll: () => run(() => desktopApi.cloudSync.oneDrivePoll()),
		googleStart: (clientId: string, clientSecret?: string) => run(() => desktopApi.cloudSync.googleStart(clientId, clientSecret), "provider:google:primary", true),
		googlePoll: () => run(() => desktopApi.cloudSync.googlePoll()),
		setExclusions: (patterns: string[]) => run(() => desktopApi.cloudSync.setExclusions(patterns)),
		addCustomPath: (input: { filePath: string; relativeTo: "project" | "home" | "absolute"; relativePath: string; projectId?: string; label?: string }) => run(() => desktopApi.cloudSync.addCustomPath(input)),
		removeCustomPath: (id: string) => run(() => desktopApi.cloudSync.removeCustomPath(id)),
		mountProject: (input: { remoteProjectId: string; remoteProjectName: string; localPath: string }) => run(() => desktopApi.cloudSync.mountProject(input)),
		unmountProject: (remoteProjectId: string) => run(() => desktopApi.cloudSync.unmountProject(remoteProjectId)),
		pickCustomPath: () => run(() => desktopApi.cloudSync.pickCustomPath()),
		pickMountDirectory: () => run(() => desktopApi.cloudSync.pickMountDirectory()),
	};
}

export type CloudSyncHook = ReturnType<typeof useCloudSync>;
