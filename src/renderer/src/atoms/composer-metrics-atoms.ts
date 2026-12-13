import { atom } from "jotai";
import type { ComposerMetricId } from "../../../shared/composerMetrics";

/** 已保存的 composer 底栏隐藏指标镜像。 */
export const hiddenComposerMetricsAtom = atom<ComposerMetricId[]>([]);
