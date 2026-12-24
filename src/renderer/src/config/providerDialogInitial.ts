import type { ProviderConfig } from "./configTypes";
import type { ProviderDialogInitial } from "./AddProviderDialog";
import { getHeaderValue, readModelOverrides } from "./providerHeaders";

/** 展开卡片编辑供应商时传给供应商页的初始值（与弹窗共用同一份草稿形状）。 */
export function providerDialogInitial(provider: ProviderConfig | undefined, name: string): ProviderDialogInitial | undefined {
	if (!provider) return undefined;
	return {
		name,
		baseUrl: provider.baseUrl ?? "",
		api: provider.api ?? "",
		apiKey: provider.apiKey ?? "",
		userAgent: getHeaderValue(provider.headers, "User-Agent"),
		compat: provider.compat,
		models: provider.models,
		// 逐模型 UA 覆盖随 provider 配置走（弹窗内可编辑，确认时由 mergeProviderDraft 合并）
		modelOverrides: readModelOverrides(provider.modelOverrides),
	};
}
