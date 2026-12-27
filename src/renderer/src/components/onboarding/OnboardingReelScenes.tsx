import { OnboardingReelScenesBottom } from "./OnboardingReelScenesBottom";
import { OnboardingReelScenesTop } from "./OnboardingReelScenesTop";
import type { ReelRefs } from "./onboardingReelRefs";

export { createReelRefs, type ReelRefs } from "./onboardingReelRefs";

/** 22s 实录的四段 1:1 原生界面（场景 1/2 与场景 3/4 分组渲染）。 */
export function OnboardingReelScenes({ refs }: { refs: ReelRefs }) {
	return (
		<>
			<OnboardingReelScenesTop refs={refs} />
			<OnboardingReelScenesBottom refs={refs} />
		</>
	);
}
