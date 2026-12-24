/**
 * 思考档位的强度阶梯：排序、特效分级、配色位置、名称切换配对。
 *
 * 移植自 dsh-claude-style（MIT）的 `features/effort/ladder.ts` 与 `name-swap.ts` 的 `pair()`。
 * 滑条两端写着「更快 / 更强」，所以档位必须按强度从低到高排——后端给的顺序不保证如此
 * （有的适配器发 `xhigh, high, low, max, medium`）。认得的 id 按强度填回原槽位，
 * 认不得的 id 留在后端给的位置上，不丢不重排。
 */

/** 档位 id → 强度，越大越强；`none` / `off` 最低。 */
const EFFORT_STRENGTH = new Map<string, number>([
	["none", 0],
	["off", 0],
	["minimal", 1],
	["light", 2],
	["low", 3],
	["medium", 4],
	["high", 5],
	["on", 5],
	["xhigh", 6],
	["max", 7],
	["ultra", 8],
]);

export function isRankedEffort(id: string): boolean {
	return EFFORT_STRENGTH.has(id);
}

/** 把后端给的档位 id 排成强度升序：认得的按强度填回原槽位，认不得的原地不动。 */
export function orderEffortIds(ids: readonly string[]): string[] {
	const ranked = ids.filter((id) => EFFORT_STRENGTH.has(id)).sort((left, right) => (EFFORT_STRENGTH.get(left) ?? 0) - (EFFORT_STRENGTH.get(right) ?? 0));
	const ordered: string[] = [];
	let next = 0;
	for (const id of ids) ordered.push(EFFORT_STRENGTH.has(id) ? ranked[next++] : id);
	return ordered;
}

/** 特效分级：rest（关闭）→ spark → pulse → surge → apex（最高档）。 */
export type EffortTier = "rest" | "spark" | "pulse" | "surge" | "apex";

/**
 * 一个档位的特效分级。多档阶梯里最强的那个档位恒为 `apex`（点阵流光只给它），
 * 与滑条点阵的判定一致；强度为 0 的档位（off / none）保持 `rest`。
 */
export function effortTier(steps: readonly { id: string }[], index: number): EffortTier {
	if (index < 0 || index >= steps.length) return "rest";
	let apexAt = -1;
	let apexStrength = 0;
	for (let at = 0; at < steps.length; at += 1) {
		const strength = EFFORT_STRENGTH.get(steps[at].id);
		if (strength !== undefined && strength > apexStrength) {
			apexStrength = strength;
			apexAt = at;
		}
	}
	if (steps.length > 1 && index === apexAt) return "apex";
	const strength = EFFORT_STRENGTH.get(steps[index].id);
	if (strength === undefined) {
		const share = steps.length < 2 ? 1 : index / (steps.length - 1);
		return share <= 0.34 ? "spark" : share <= 0.67 ? "pulse" : "surge";
	}
	if (strength === 0) return "rest";
	return strength <= 3 ? "spark" : strength === 4 ? "pulse" : "surge";
}

/**
 * 档位在配色渐变上的位置（0..1），或 null 表示「没有强度」——关闭档保持常态文字色。
 */
export function effortTint(steps: readonly { id: string }[], index: number): number | null {
	if (index < 0 || index >= steps.length) return null;
	if (EFFORT_STRENGTH.get(steps[index].id) === 0) return null;
	return steps.length < 2 ? 1 : index / (steps.length - 1);
}

/** 名称两层：离站档（base）、进站档（target）与切换进度（0..1）。 */
export interface EffortNamePair {
	base: number;
	target: number;
	progress: number;
}

/**
 * 拖拽中的名称配对：滑块在两档之间时，旧名淡出、新名淡入，进度就是滑块在这段里的位置。
 * 向右拖（direction > 0）时进站档是下一档，向左拖时是上一档；没在拖时两层都是当前档。
 */
export function effortNamePair(travel: number, direction: number, span: number, max: number, selected: number): EffortNamePair {
	if (max <= 0) return { base: max, target: max, progress: 0 };
	const position = span === 0 ? 0 : Math.max(0, Math.min(max, (travel / span) * max));
	if (direction > 0) {
		if (position >= max) return { base: max, target: max, progress: 0 };
		const from = Math.floor(position);
		return { base: from, target: Math.min(max, from + 1), progress: position - from };
	}
	if (direction < 0) {
		if (position <= 0) return { base: 0, target: 0, progress: 0 };
		const to = Math.floor(position);
		return { base: Math.min(max, to + 1), target: to, progress: 1 - (position - to) };
	}
	return { base: selected, target: selected, progress: 0 };
}
