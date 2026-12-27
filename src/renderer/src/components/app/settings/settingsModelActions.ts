import type { AppSettings, AvailableModel } from "../../../../../shared/types";

/** 设置页通用模型选择动作：写入草稿并关闭选择器。 */
export function pickGitCommitModel(model: AvailableModel, updateDraft: (patch: Partial<AppSettings>) => void, closePicker: () => void): void {
	updateDraft({ gitCommitMessageProvider: model.provider, gitCommitMessageModel: model.id });
	closePicker();
}

/** 设置页通用收藏切换：与输入框模型选择器共用 settings.favoriteModels。 */
export function toggleFavoriteModel(provider: string, modelId: string, favoriteModels: readonly string[] | undefined, updateDraft: (patch: Partial<AppSettings>) => void): void {
	const key = `${provider}/${modelId}`;
	const favorites = favoriteModels ?? [];
	updateDraft({ favoriteModels: favorites.includes(key) ? favorites.filter((item) => item !== key) : [...favorites, key] });
}
