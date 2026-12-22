import { t } from "../i18n";
import { Button } from "../components/ui-shadcn/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui-shadcn/dialog";
import { ModelCompatPanel } from "./ModelCompatPanel";
import type { ModelCompatSuggestion } from "./modelCompatFields";
import type { ProviderCompat } from "./configTypes";

/**
 * 逐模型兼容性弹框（从 ModelsTable 抽出的受控 Dialog，行为不变）：
 * 与计费/UA 同模式，改动即保存；面板管理的键见 modelCompatFields，手写的非布尔/非管理键原样保留。
 */
export function ModelCompatDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; compat: ProviderCompat | undefined; suggestion: ModelCompatSuggestion | null; onChange: (next: ProviderCompat | undefined) => void }) {
	return (
		<Dialog open={props.open} onOpenChange={props.onOpenChange}>
			{/* scroll-ok: bounded —— 面板字段集固定（兼容开关枚举），不随数据行数增长；视口只是给窄窗口兜底。 */}
			<DialogContent className="max-h-[calc(100vh-4rem)] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{t("config.modelCompat")}</DialogTitle>
					<DialogDescription>{t("config.modelCompatDialogDesc")}</DialogDescription>
				</DialogHeader>
				<ModelCompatPanel value={props.compat} suggestion={props.suggestion} onChange={props.onChange} />
				<DialogFooter>
					<Button variant="default" size="sm" onClick={() => props.onOpenChange(false)}>
						{t("common.done")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
