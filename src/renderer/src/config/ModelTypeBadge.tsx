import { t } from "../i18n";
import { normalizeModelType } from "../../../shared/modelType";

/**
 * 非聊天模型（pi 1.11.0 models.json `type: "image" | "classifier"`）的行内标记与占位。
 * 聊天专用控件（思考档位、推理、隐藏、重置为自适应、逐模型 UA/兼容）在 ModelsTable 里
 * 对这些行隐藏；高级字段（imageModelOverrides / classifierModelOverrides 等）走源文件编辑。
 */
export function ModelTypeBadge({ type }: { type?: unknown }) {
	const modelType = normalizeModelType(type);
	if (modelType === "chat") return null;
	return (
		<span className="shrink-0 rounded-full border border-border-subtle px-1.5 py-px font-mono text-micro text-text-tertiary" title={t("config.modelTypeHint")}>
			{t(modelType === "image" ? "config.modelType.image" : "config.modelType.classifier")}
		</span>
	);
}

export function NonChatModelCell() {
	return (
		<span className="inline-flex h-7 items-center px-2 font-mono text-micro text-text-tertiary" title={t("config.modelTypeHint")}>
			—
		</span>
	);
}
