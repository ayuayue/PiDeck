/**
 * 配置页「一次保存多个脏来源」时的成功 toast 抑制门。
 *
 * 背景：保存并关闭 / 切换环境前保存 / 嵌入分区 saveAllDirty 会逐个保存 models、auth、
 * settings、raw… 每个子页保存成功各自弹一条「配置已保存」，一次操作连弹 N 条。
 * 批量入口在循环外打开抑制门，各页成功 toast 静默，结束后由批量入口统一弹一条汇总。
 * 只抑制成功提示；失败走错误条 / 独立错误 toast，不受影响。
 */
let suppressedDepth = 0;

export function isConfigSaveToastSuppressed(): boolean {
	return suppressedDepth > 0;
}

/** 批量保存期间静默、结束后恢复的 toast 出口（固定 2500ms）。 */
export function createGuardedShowToast(show: (message: string, duration?: number) => void): (message: string) => void {
	return (message) => {
		if (suppressedDepth > 0) return;
		show(message, 2500);
	};
}

export async function withConfigSaveToastsSuppressed<T>(run: () => Promise<T>): Promise<T> {
	suppressedDepth += 1;
	try {
		return await run();
	} finally {
		suppressedDepth -= 1;
	}
}
