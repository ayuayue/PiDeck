/** Only the newest search may reposition the viewport, even when its target was already loaded. */
export async function navigateWebSearch(options: { intent: { current: number }; active: () => boolean; jump: () => boolean; cursor: () => number | null | undefined; load: (intent: number) => Promise<boolean>; failed: () => void; frame: () => Promise<void>; limit: number }) {
	const intent = ++options.intent.current;
	const current = () => options.intent.current === intent && options.active();
	for (let page = 0; page <= options.limit && current(); page++) {
		if (options.jump()) return;
		const before = options.cursor();
		if (page === options.limit || before == null) return;
		const advanced = await options.load(intent);
		if (!current()) return;
		const after = options.cursor();
		if (!advanced || (after != null && after >= before)) {
			options.failed();
			return;
		}
		await options.frame();
	}
}
