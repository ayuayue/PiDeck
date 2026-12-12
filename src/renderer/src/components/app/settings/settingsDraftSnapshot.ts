import { useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { AppSettings } from "../../../../../shared/types";
import { deepClone } from "../../../utils/deepEqual";
import { computeDirtyFields } from "./settingsDirtyFields";

/** 空脏集合：草稿与基准是同一棵树时唯一可能的结果。复用同一实例，避免下游 memo 每次失效。 */
export const NO_DIRTY_FIELDS: Set<string> = new Set<string>();

/**
 * 打开设置时的快照：**只克隆一次**，草稿与初始基准共享同一棵刚克隆的树。
 *
 * 为什么安全：草稿的所有写入都走不可变展开（app/settings/* 里没有 `draft.x.y = ...` 的原地赋值，
 * 可用 grep 复核），所以基准不会被后续编辑污染；保存时由调用方推进基准，重置时重新克隆。
 * 为什么值得：设置对象有几十个键，深克隆要遍历整棵树，旧实现在同一份数据上做了两次。
 */
export function useSettingsDraftSnapshot(source: AppSettings): {
	draft: AppSettings;
	setDraft: Dispatch<SetStateAction<AppSettings>>;
	base: MutableRefObject<AppSettings>;
} {
	const initialRef = useRef<AppSettings | null>(null);
	if (initialRef.current === null) initialRef.current = deepClone(source);
	const [draft, setDraft] = useState<AppSettings>(() => initialRef.current as AppSettings);
	const base = useRef<AppSettings>(initialRef.current as AppSettings);
	return { draft, setDraft, base };
}

/**
 * 脏字段：草稿与基准的真实差异（深比较）。
 *
 * 两者是同一棵树时（刚打开、刚保存）不可能有差异，直接返回空集合，省掉整份深比较。
 */
export function dirtyFieldsOf(draft: AppSettings, base: AppSettings): Set<string> {
	if (draft === base) return NO_DIRTY_FIELDS;
	return computeDirtyFields(draft as Record<string, unknown>, base as Record<string, unknown>);
}
