import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const phases = ["startup", "idle", "files", "settings", "settled-usage"];
function median(values) {
	const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
	if (!sorted.length) return null;
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
function round(value) {
	return value === null ? null : Math.round(value * 100) / 100;
}
function memory(row) {
	const processes = row.processes ?? [];
	return {
		rssMiB: round(processes.reduce((total, process) => total + (process.memory?.workingSetSize ?? 0), 0) / 1024),
		privateMiB: round(processes.reduce((total, process) => total + (process.memory?.privateBytes ?? 0), 0) / 1024),
		rendererHeapMiB: round(row.renderer?.heap?.usedJSHeapSize / 1048576 || null),
		mainHeapMiB: round(row.main?.heapUsed / 1048576 || null),
		cpuPercent: round(processes.reduce((total, process) => total + (process.cpu?.percentCPUUsage ?? 0), 0)),
		processTypes: Object.fromEntries([...new Set(processes.map((process) => process.type))].sort().map((type) => [type, processes.filter((process) => process.type === type).length])),
	};
}
export async function analyzeRuns(directory, label) {
	const runs = [];
	for (let index = 0; ; index += 1) {
		try {
			const result = JSON.parse(await readFile(join(directory, `${label}-${index}.json`), "utf8"));
			runs.push({
				file: `${label}-${index}.json`,
				mode: result.mode,
				readyMs: result.readyUptimeMs,
				drawerMs: result.timings?.projectAndDrawerMs,
				settingsMs: result.timings?.settingsOpenMs,
				mountedFileRows: result.mountedFileRows,
				samples: Object.fromEntries(
					phases.map((phase) => {
						const selected = result.samples.filter((row) => row.phase === phase);
						// Drop the first idle frame after readiness; keep each run as an independent sample.
						const idle = phase === "idle" ? selected.slice(2) : selected;
						return [phase, idle.length ? memory(idle.at(-1)) : null];
					}),
				),
				errors: result.errors ?? [],
			});
		} catch (error) {
			if (error.code === "ENOENT") break;
			throw error;
		}
	}
	if (!runs.length) throw new Error(`No ${label}-<n>.json runs in ${directory}`);
	const summary = {
		label,
		runs: runs.length,
		mode: runs.map((run) => run.mode),
		median: {
			readyMs: round(median(runs.map((run) => run.readyMs))),
			drawerMs: round(median(runs.map((run) => run.drawerMs))),
			settingsMs: round(median(runs.map((run) => run.settingsMs))),
			memory: Object.fromEntries(phases.map((phase) => [phase, Object.fromEntries(["rssMiB", "privateMiB", "rendererHeapMiB", "mainHeapMiB", "cpuPercent"].map((metric) => [metric, round(median(runs.map((run) => run.samples[phase]?.[metric])))]))])),
		},
		perRun: runs,
	};
	return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const [directory, ...labels] = process.argv.slice(2);
	if (!directory || labels.length === 0) throw new Error("Usage: node scripts/analyze-performance-audit.mjs <evidence-dir> <label> [label ...]");
	const summaries = [];
	for (const label of labels) summaries.push(await analyzeRuns(resolve(directory), label));
	console.log(JSON.stringify({ directory: resolve(directory), summaries }, null, 2));
}
