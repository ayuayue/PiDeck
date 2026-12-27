import { atom } from "jotai";
import type { OnboardingStep } from "../utils/onboardingLogic";

/** 本地已看过/完成引导标记（与设置 piEnvironmentChecked 双保险）。 */
export const ONBOARDING_COMPLETED_STORAGE_KEY = "pideck:onboarding-completed:v1";

export type OnboardingRequestState = {
	open: boolean;
	initialStep: OnboardingStep;
	source: "startup" | "manual";
};

export const onboardingRequestAtom = atom<OnboardingRequestState>({
	open: false,
	initialStep: 0,
	source: "manual",
});

export const openOnboardingAtom = atom(null, (_get, set, payload?: { initialStep?: OnboardingStep; source?: "startup" | "manual" }) => {
	set(onboardingRequestAtom, {
		open: true,
		initialStep: payload?.initialStep ?? 0,
		source: payload?.source ?? "manual",
	});
});

export const closeOnboardingAtom = atom(null, (_get, set) => {
	set(onboardingRequestAtom, (prev) => ({ ...prev, open: false }));
});

export function isOnboardingMarkedComplete(): boolean {
	try {
		return typeof localStorage !== "undefined" && localStorage.getItem(ONBOARDING_COMPLETED_STORAGE_KEY) === "1";
	} catch {
		return false;
	}
}

export function markOnboardingComplete(): void {
	try {
		if (typeof localStorage !== "undefined") localStorage.setItem(ONBOARDING_COMPLETED_STORAGE_KEY, "1");
	} catch {
		// localStorage 不可用时仅依赖 settings.piEnvironmentChecked 兜底
	}
}
