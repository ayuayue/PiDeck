import { signal } from "nsh";
import type { PideckApi, PluginRecord, PluginRecords, PluginRecordScope } from "../api";

export const RECORD_LIMIT = 100;
export function validRecord(item: PluginRecord) {
  return !!item.title.trim() && item.title.length <= 80 && item.body.length <= 4096 &&
    !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(item.title) &&
    !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(item.body);
}

// Each mounted collection owns one scope. Never retarget an outstanding write upon navigation.
export function createRecords(api: Pick<PideckApi, "pluginRecordsGet" | "pluginRecordsSave">,
  scope: PluginRecordScope, active: () => boolean) {
  const snapshot = signal<PluginRecords | null>(null);
  const busy = signal(false);
  const error = signal("");
  async function request(items?: PluginRecord[]) {
    const current = snapshot();
    if (!active() || busy() || (items && !current)) return false;
    busy.set(true);
    error.set("");
    try {
      const next = items && current
        ? await api.pluginRecordsSave({ ...scope, revision: current.revision, items })
        : await api.pluginRecordsGet(scope);
      if (!active()) return false;
      snapshot.set(next);
      return true;
    } catch (e) {
      if (active()) error.set(String(e).includes("PLUGIN_RECORDS_CONFLICT")
        ? "记录已在其他窗口更新，请复制未保存的内容后重新加载。"
        : items ? "记录保存失败，原数据未更改。" : "记录加载失败，请重试。");
      return false;
    } finally {
      busy.set(false);
    }
  }
  function save(draft: PluginRecord) {
    const current = snapshot();
    if (!current || !validRecord(draft)) return false;
    const items = current.items;
    let id = draft.id;
    if (id) {
      if (!items.some(row => row.id === id)) return false;
    } else {
      if (items.length >= RECORD_LIMIT) return false;
      let n = 1;
      while (items.some(row => row.id === `r${n}`)) n++;
      id = `r${n}`;
    }
    return request([{ id, title: draft.title.trim(), body: draft.body }, ...items.filter(row => row.id !== id)]);
  }
  function remove(id: string) {
    const items = snapshot()?.items;
    if (!items?.some(row => row.id === id)) return false;
    return request(items.filter(row => row.id !== id));
  }
  return { snapshot, busy, error, load: () => request(), save, remove };
}
