import { useCallback } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import type { AppSettings } from "../../../../shared/types";
import { closeOnboardingAtom, markOnboardingComplete, onboardingRequestAtom } from "../../atoms/onboarding-atoms";
import { desktopApi as api } from "../../desktopApi";
import { markCommandPaletteOnboardingSeen } from "../overlays/CommandPaletteOnboarding";
import type { NoticeKind } from "../../utils/notice";
import { OnboardingOverlay } from "./OnboardingOverlay";

export interface OnboardingOverlayHostProps {
	settings: AppSettings;
	setSettings: (next: AppSettings) => void;
	showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
	onOpenProject?: () => void;
}

/** 根级常驻宿主：订阅 onboardingRequestAtom，关闭时写本地 + 设置双保险标记。 */
export function OnboardingOverlayHost({ settings, setSettings, showToast, onOpenProject }: OnboardingOverlayHostProps) {
	const request = useAtomValue(onboardingRequestAtom);
	const close = useSetAtom(closeOnboardingAtom);

	const handleClose = useCallback(() => {
		markOnboardingComplete();
		// 新引导收尾已包含快捷键卡片，不再弹旧版命令面板首次引导，避免二次打扰。
		markCommandPaletteOnboardingSeen();
		void api.settings
			.update({ piEnvironmentChecked: true })
			.then((next) => {
				if (next) setSettings(next);
			})
			.catch(() => undefined);
		close();
	}, [close, setSettings]);

	if (!request.open) return null;
	return <OnboardingOverlay key={`${request.source}-${request.initialStep}`} initialStep={request.initialStep} settings={settings} setSettings={setSettings} showToast={showToast} onOpenProject={onOpenProject} onClose={handleClose} />;
}
