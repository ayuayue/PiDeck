/**
 * 向上翻时「画面有没有往新处跳」的判据。
 *
 * 抽成无依赖的纯函数，原因有两条：
 *  1. e2e 里跑 1200 轮很慢，且真实场景很难稳定造出乱序；
 *  2. 这条判据被写反过一次——把「向上翻序号应当变小」写成变大，
 *     正常路径反而报违规。这种错只有构造数据能守住，构造数据要能直接 import。
 *
 * @param previousFirst 上一屏最靠上的轮次序号（向上翻时应当越来越小）
 * @param currentFirst 这一屏最靠上的轮次序号
 * @returns 违规说明；正常返回 null
 */
export function detectBackwardsJump(previousFirst: number | undefined, currentFirst: number | undefined): string | null {
	if (previousFirst === undefined || currentFirst === undefined) return null;
	// 向上翻：当前屏首项应当小于上一屏首项。大于就说明画面往新处跳了。
	if (currentFirst <= previousFirst) return null;
	return "翻上却往新处跳：上一屏最靠上第 " + previousFirst + " 问，这一屏首项第 " + currentFirst + " 问";
}
