import { useCallback, useEffect, useRef } from "react";
import type { AppSettings } from "../../../../../shared/types";
import { applyLiteMode, pickLiteModeOverriddenFields, restoreLiteModeOverriddenFields, type LiteModeOverriddenValues } from "../../../../../shared/liteMode";
import { desktopApi } from "../../../desktopApi";

/**
 * 极简模式草稿控制器：
 * - 开启时把覆盖值叠进草稿（被接管的行显示生效值）；
 * - 关闭时恢复开启前的用户原值，避免合并后的 hiddenModules / 覆盖标量被保存写回磁盘；
 * - 打开弹窗时极简已开启则从主进程取磁盘原值（settings:get 返回的是叠加后的生效值）。
 */
export function useLiteModeDraft(draftRef: { current: AppSettings }, setDraft: (next: AppSettings) => void, initialLiteMode: boolean) {
	const rawFieldsRef = useRef<LiteModeOverriddenValues | null>(null);
	const restorePendingRef = useRef(false);

	useEffect(() => {
		if (!initialLiteMode) return;
		let cancelled = false;
		void desktopApi.settings
			.getRaw()
			.then((raw) => {
				if (cancelled || rawFieldsRef.current) return;
				rawFieldsRef.current = pickLiteModeOverriddenFields(raw);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [initialLiteMode]);

	const applyDraft = useCallback(
		(next: AppSettings) => {
			draftRef.current = next;
			setDraft(next);
		},
		[draftRef, setDraft],
	);

	const resetDraft = useCallback(
		(next: AppSettings) => {
			restorePendingRef.current = false;
			applyDraft(next);
		},
		[applyDraft],
	);

	/** 处理 liteMode 开关切换；patch 未涉及 liteMode 时返回 null。 */
	const resolveLiteToggle = useCallback(
		(prev: AppSettings, next: AppSettings, patch: Partial<AppSettings>): AppSettings | null => {
			if (!("liteMode" in patch)) return null;
			if (patch.liteMode === true) {
				restorePendingRef.current = false;
				if (prev.liteMode !== true) rawFieldsRef.current = pickLiteModeOverriddenFields(prev);
				return applyLiteMode(next);
			}
			if (patch.liteMode === false && prev.liteMode === true) {
				const raw = rawFieldsRef.current;
				if (raw) return restoreLiteModeOverriddenFields(next, raw);
				restorePendingRef.current = true;
				void desktopApi.settings
					.getRaw()
					.then((rawSettings) => {
						const rawFields = pickLiteModeOverriddenFields(rawSettings);
						rawFieldsRef.current = rawFields;
						if (!restorePendingRef.current) return;
						restorePendingRef.current = false;
						const current = draftRef.current;
						if (current.liteMode !== false) return;
						applyDraft(restoreLiteModeOverriddenFields(current, rawFields));
					})
					.catch(() => undefined);
			}
			return next;
		},
		[applyDraft, draftRef],
	);

	return { applyDraft, resetDraft, resolveLiteToggle };
}
