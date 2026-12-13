import { useEffect } from "react";
import { useSetAtom } from "jotai";
import type { ComposerMetricId } from "../../../../shared/composerMetrics";
import { normalizeHiddenComposerMetrics } from "../../../../shared/composerMetrics";
import type { TpsDisplayMode } from "../../../../shared/types/settings";
import { normalizeTpsDisplayMode } from "../../../../shared/tps";
import { hiddenComposerMetricsAtom } from "../../atoms/composer-metrics-atoms";
import { tpsDisplayModeAtom } from "../../atoms/tps-atoms";

const EMPTY_HIDDEN_METRICS: readonly ComposerMetricId[] = [];

/** 首次读取和保存设置都同步到 atom；草稿修改不会提前影响会话指标。 */
export function useTpsDisplayMode(mode: TpsDisplayMode, hiddenMetrics: readonly ComposerMetricId[] = EMPTY_HIDDEN_METRICS): void {
	const setMode = useSetAtom(tpsDisplayModeAtom);
	const setHiddenMetrics = useSetAtom(hiddenComposerMetricsAtom);
	useEffect(() => {
		setMode(normalizeTpsDisplayMode(mode));
		setHiddenMetrics(normalizeHiddenComposerMetrics(hiddenMetrics));
	}, [mode, hiddenMetrics, setMode, setHiddenMetrics]);
}
