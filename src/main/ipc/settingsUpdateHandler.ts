import type { AppSettings } from "../../shared/types";
import type { SettingsCommit, SettingsStore } from "../settings/SettingsStore";

/** 同批 IPC 只对最终提交执行一次热更新；前一批尚在启停服务时，后一批按提交顺序接续。 */
export function createSettingsUpdateHandler(store: SettingsStore, apply: (patch: Partial<AppSettings>, previous: AppSettings, settings: AppSettings) => Promise<AppSettings>) {
	const batches = new WeakMap<Promise<SettingsCommit>, { patch: Partial<AppSettings>; applied: Promise<AppSettings> }>();
	let effects: Promise<unknown> = Promise.resolve();
	return (_event: unknown, patch: Partial<AppSettings>) => {
		const commit = store.updateWithPrevious(patch);
		const existing = batches.get(commit);
		if (existing) {
			Object.assign(existing.patch, patch);
			return existing.applied;
		}
		const changed: Partial<AppSettings> = Object.assign(Object.create(null), patch);
		const applied = commit.then(({ previous, settings }) => {
			const run = effects.catch(() => undefined).then(() => apply(changed, previous, settings));
			effects = run;
			return run;
		});
		batches.set(commit, { patch: changed, applied });
		return applied;
	};
}
