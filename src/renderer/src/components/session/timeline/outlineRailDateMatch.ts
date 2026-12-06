import type { OutlineRailItem } from "./outlineRailTicks";
import { railKeyOf } from "./outlineRailTicks";

/**
 * 目录项与 live 提问的补配窗口（毫秒）。
 *
 * 为什么需要补配：目录项的时间戳来自**写盘后的消息**，live 提问的时间戳来自 PiDeck 当场渲染的
 * 那条消息——同一条提问两侧能差 4ms 到 1.5s（实测 8 条提问的前 3 条：4ms / 643ms / 1469ms）。
 * 只认毫秒精确相等时，同一条提问会变成「目录占位一条 + live 追加一条」两根刻度，用户看到
 * 刻度重复、点重复那根跳到同一轮。
 *
 * 窗口取 5000ms 与 SessionHistoryReader 的既有先例一致（那边用同一窗口把写盘条目配回内存消息）。
 */
export const LIVE_DIRECTORY_MATCH_WINDOW_MS = 5_000;

/** 标题归一化：只留字母、数字、汉字，符号与空白不参与比较。 */
function railTitleKey(value: string | undefined): string {
	return (value ?? "").replace(/[\s\p{P}\p{S}]+/gu, "");
}

/** 两侧标题能否指同一句话：相等，或较短者是较长者前缀且够长（否则两个「回答」会互配）。 */
function railTitlesAgree(left: string | undefined, right: string | undefined): boolean {
	const a = railTitleKey(left);
	const b = railTitleKey(right);
	if (!a || !b) return true;
	if (a === b) return true;
	const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
	return shorter.length >= 8 && longer.startsWith(shorter);
}

type DirectoryEntry = { entryId: string; messageTimestamp?: number; title?: string };

/**
 * 把「已写盘但页面里还没有编号」的目录项，按顺序配给「页面里已经渲染但没有编号」的提问。
 *
 * 只在**目录项少于 live 项**时做：目录是已写盘子集，写盘总是落后一步。数量相等时一次都不猜，
 * 保留「同一秒两条真实消息仍是两条刻度」的既有语义（判据：outlineRailDuplicate 的 same prompt）。
 *
 * 每条配对必须同时满足：保序（两侧按时间升序单向推进）、一对一（不复用）、时间差在窗口内、
 * 标题相等或前缀一致。任一侧同一时间戳出现两次时视为无法判定，该项不参与配对。
 */
export function matchDirectoryToLive(directoryEntries: ReadonlyArray<DirectoryEntry>, loadedItems: ReadonlyArray<OutlineRailItem>, isAmbiguousTimestamp: (timestamp: number) => boolean): Map<string, OutlineRailItem> {
	const matches = new Map<string, OutlineRailItem>();

	// live 侧同一时间戳出现两次时同样是歧义：谁配谁都是猜，一律不参与补配。
	const liveTimestampCount = new Map<number, number>();
	for (const item of loadedItems) {
		const stamp = item.persistedTimestamp;
		if (!item.entryId && typeof stamp === "number" && Number.isFinite(stamp)) liveTimestampCount.set(stamp, (liveTimestampCount.get(stamp) ?? 0) + 1);
	}
	const liveUnmatched = loadedItems.filter((item) => !item.entryId && typeof item.persistedTimestamp === "number" && Number.isFinite(item.persistedTimestamp) && liveTimestampCount.get(item.persistedTimestamp) === 1 && !isAmbiguousTimestamp(item.persistedTimestamp));

	const loadedEntryIds = new Set(loadedItems.filter((item) => item.entryId).map((item) => railKeyOf(item)));
	const directoryUnmatched = directoryEntries.filter((entry) => !loadedEntryIds.has("e:" + entry.entryId) && typeof entry.messageTimestamp === "number" && Number.isFinite(entry.messageTimestamp));

	if (directoryUnmatched.length === 0 || directoryUnmatched.length >= liveUnmatched.length) return matches;

	const claimedLive = new Set<string>();
	const orderedDirectory = [...directoryUnmatched].sort((left, right) => (left.messageTimestamp ?? 0) - (right.messageTimestamp ?? 0));
	const orderedLive = [...liveUnmatched].sort((left, right) => (left.persistedTimestamp ?? 0) - (right.persistedTimestamp ?? 0));
	let cursor = 0;
	for (const entry of orderedDirectory) {
		const entryTimestamp = entry.messageTimestamp as number;
		while (cursor < orderedLive.length) {
			const candidate = orderedLive[cursor];
			const key = railKeyOf(candidate);
			const delta = Math.abs(entryTimestamp - (candidate.persistedTimestamp as number));
			if (claimedLive.has(key) || delta > LIVE_DIRECTORY_MATCH_WINDOW_MS || !railTitlesAgree(entry.title, candidate.title)) {
				cursor += 1;
				continue;
			}
			claimedLive.add(key);
			matches.set(entry.entryId, candidate);
			cursor += 1;
			break;
		}
	}
	return matches;
}
