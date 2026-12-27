import type { createStore } from "jotai";
import type { AppSettings } from "../../../shared/types";
import { dshRuntimeStatusAtom } from "../atoms/dsh-atoms";
import { openOnboardingAtom, isOnboardingMarkedComplete, markOnboardingComplete } from "../atoms/onboarding-atoms";
import { desktopApi as api } from "../desktopApi";
import { listConfiguredProviderNames, resolveOnboardingLaunchPlan } from "./onboardingLogic";

/**
 * 首次启动引导预检：
 * 1. 并发探测 Pi、DSH、当前已配置供应商（auth.json + models.json）；
 * 2. 用纯策略 resolveOnboardingLaunchPlan 决定是否打开引导、从哪一步开始；
 * 3. 老用户（已有可用引擎且已配好至少一个供应商）静默标记完成并跳过，不打扰；
 * 4. 任何探测失败都安全降级为打开引导，绝不因异常阻断应用启动。
 */
export async function runOnboardingStartupCheck(deps: { store: ReturnType<typeof createStore>; settings: AppSettings }): Promise<void> {
	const { store, settings } = deps;
	const [piStatus, dshStatus, authRes, modelsRes] = await Promise.all([api.pi.check(false).catch(() => null), api.sessions.getDshRuntimeStatus().catch(() => ({ state: store.get(dshRuntimeStatusAtom).state })), api.config.getAuth().catch(() => null), api.config.getModels().catch(() => null)]);

	const piInstalled = piStatus ? Boolean(piStatus.installed) : Boolean(settings.piInstall);
	const dshInstalled = dshStatus?.state === "installed";
	const configuredProviders = listConfiguredProviderNames(authRes?.parsed, modelsRes?.parsed);
	const alreadyCompleted = isOnboardingMarkedComplete() || settings.piEnvironmentChecked === true;

	const plan = resolveOnboardingLaunchPlan({
		piInstalled,
		dshInstalled,
		configuredProviders,
		alreadyCompleted,
		manual: false,
	});

	if (plan.shouldOpen) {
		store.set(openOnboardingAtom, { initialStep: plan.initialStep, source: "startup" });
		return;
	}

	// 老用户已有环境与模型配置但尚未写过引导标记：静默标记完成，避免下次启动重复探测打扰。
	if (!alreadyCompleted && plan.envReady && plan.providerReady) {
		markOnboardingComplete();
		try {
			await api.settings.update({ piEnvironmentChecked: true });
		} catch {
			// 写设置失败不阻断启动
		}
	}
}
