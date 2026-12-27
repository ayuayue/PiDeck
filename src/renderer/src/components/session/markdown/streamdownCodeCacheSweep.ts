/**
 * Zero-dependency sweeper registry for the lazy-loaded Streamdown code highlight cache.
 *
 * Why separate from boundedCodePlugin.ts: useIdleSessionReclaim runs at startup and
 * must not statically import shiki into the initial renderer chunk.
 */
type CacheSweeper = (at?: number) => number;

let registeredSweeper: CacheSweeper | null = null;

export function registerStreamdownCodeCacheSweeper(sweeper: CacheSweeper): void {
	registeredSweeper = sweeper;
}

export function sweepExpiredStreamdownCodeCache(at?: number): number {
	return registeredSweeper ? registeredSweeper(at) : 0;
}
