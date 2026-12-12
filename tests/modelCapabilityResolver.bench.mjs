/** Reproducible resolver and save fan-out benchmark against the bundled real pi-ai catalog.
 * Run: node tests/modelCapabilityResolver.bench.mjs [rounds]
 * Resolver timings isolate candidate construction/query; save timing uses a 1ms-requested timer mock lookup.
 */
import { createHash } from "node:crypto";
import { arch, cpus, platform, release } from "node:os";
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { resolveModelSpecFromCatalogs } = loadTsCommonJs("src/main/pi/modelCapabilityResolver.ts");
const { resolveModelSpecFromCatalogs: resolveBaseline } = loadTsCommonJs("tests/fixtures/modelCapabilityBaseline/modelCapabilityResolver.ts");
const { collectModelSpecPatches, computeModelSpecPatches, applyModelPatches } = loadTsCommonJs("src/renderer/src/utils/modelSpecAutoFill.ts");
const { buildPiAiCatalogIndex, loadPiAiCatalogEntries, piAiCatalogEntryType } = loadTsCommonJs("src/main/pi/piAiBuiltinCatalog.ts");
const rounds = Math.max(3, Number(process.argv[2]) || 7);
const entries = loadPiAiCatalogEntries();
const chats = entries.filter((entry) => piAiCatalogEntryType(entry) === "chat" && entry.provider?.trim() && entry.id.trim());
const inputs = [...new Map(chats.map((entry) => [entry.id, { providerName: "relay", modelId: entry.id }])).values()];
const repeated = inputs[Math.floor(inputs.length / 2)];
const uniqueQueries = inputs.slice(0, Math.min(inputs.length, 300));
const saveRows = Array.from({ length: 300 }, (_, index) => ({ id: uniqueQueries[index % uniqueQueries.length].modelId, name: `Model ${index}` }));
const saveModels = { providers: { relay: { models: saveRows } } };

function median(values) {
	return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}
function measure(fn, count) {
	const start = performance.now();
	for (let i = 0; i < count; i += 1) fn(i);
	return (performance.now() - start) / count;
}
async function measureSave(work) {
	let active = 0;
	let peak = 0;
	const lookup = async () => {
		peak = Math.max(peak, ++active);
		await new Promise((resolve) => setTimeout(resolve, 1));
		active--;
		return null;
	};
	const start = performance.now();
	const result = await work(lookup);
	return { milliseconds: performance.now() - start, peak, result };
}
async function runUnboundedSave(lookup) {
	const specs = await Promise.all(saveRows.map((row) => lookup("relay", row.id, row.name)));
	const providers = { relay: { models: saveRows.map((row, index) => applyModelPatches(row, computeModelSpecPatches(row, specs[index]))) } };
	return { providers, filledCount: providers.relay.models.length };
}

const samples = { uncachedRepeated: [], preparedRepeated: [], uncachedUnique: [], preparedUnique: [], saveUncachedLocalResolver: [], savePreparedLocalResolver: [], saveUnboundedMockIpc: [], saveBoundedMockIpc: [] };
let unboundedPeak = 0;
let boundedPeak = 0;
for (let round = 0; round < rounds; round += 1) {
	const uncachedRepeatedIndex = buildPiAiCatalogIndex(entries);
	samples.uncachedRepeated.push(measure(() => resolveBaseline(repeated, uncachedRepeatedIndex), 300));
	const preparedRepeatedIndex = buildPiAiCatalogIndex(entries);
	let start = performance.now();
	resolveModelSpecFromCatalogs(repeated, preparedRepeatedIndex);
	const coldPreparationMs = performance.now() - start;
	const repeatedWarmMs = measure(() => resolveModelSpecFromCatalogs(repeated, preparedRepeatedIndex), 300);
	samples.preparedRepeated.push({ coldPreparationMs, warmPerLookupMs: repeatedWarmMs });

	const uncachedUniqueIndex = buildPiAiCatalogIndex(entries);
	start = performance.now();
	for (const query of uniqueQueries) resolveBaseline(query, uncachedUniqueIndex);
	samples.uncachedUnique.push((performance.now() - start) / uniqueQueries.length);
	const preparedUniqueIndex = buildPiAiCatalogIndex(entries);
	resolveModelSpecFromCatalogs(uniqueQueries[0], preparedUniqueIndex);
	start = performance.now();
	for (const query of uniqueQueries) resolveModelSpecFromCatalogs(query, preparedUniqueIndex);
	samples.preparedUnique.push((performance.now() - start) / uniqueQueries.length);

	const saveBaselineIndex = buildPiAiCatalogIndex(entries);
	start = performance.now();
	const baselineSave = await runUnboundedSave(async (providerName, modelId, modelName) => resolveBaseline({ providerName, modelId, modelName }, saveBaselineIndex));
	samples.saveUncachedLocalResolver.push(performance.now() - start);
	const savePreparedIndex = buildPiAiCatalogIndex(entries);
	start = performance.now();
	const preparedSave = await collectModelSpecPatches(saveModels, async (providerName, modelId, modelName) => resolveModelSpecFromCatalogs({ providerName, modelId, modelName }, savePreparedIndex));
	samples.savePreparedLocalResolver.push(performance.now() - start);
	assert.deepEqual(JSON.parse(JSON.stringify(baselineSave)), JSON.parse(JSON.stringify(preparedSave)), "local resolver save preparation must retain every patch");

	const unbounded = await measureSave(runUnboundedSave);
	const bounded = await measureSave((lookup) => collectModelSpecPatches(saveModels, lookup));
	assert.deepEqual(JSON.parse(JSON.stringify(unbounded.result)), JSON.parse(JSON.stringify(bounded.result)), "both save paths must produce identical model patches");
	samples.saveUnboundedMockIpc.push(unbounded.milliseconds);
	samples.saveBoundedMockIpc.push(bounded.milliseconds);
	unboundedPeak = Math.max(unboundedPeak, unbounded.peak);
	boundedPeak = Math.max(boundedPeak, bounded.peak);
}
const medianCold = median(samples.preparedRepeated.map((sample) => sample.coldPreparationMs));
const medianWarmRepeated = median(samples.preparedRepeated.map((sample) => sample.warmPerLookupMs));
console.log(
	JSON.stringify(
		{
			environment: { node: process.version, platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model ?? "unknown" },
			catalog: { entries: entries.length, chats: chats.length, sha256: createHash("sha256").update(JSON.stringify(entries)).digest("hex") },
			workload: { uniqueQueries: inputs.length, uniqueQuerySample: uniqueQueries.length, repeatedQuery: repeated, repeatedLoops: 300 },
			saveWorkload: { modelRows: saveRows.length, mockIpcTimerRequestedMs: 1, concurrencyCap: 8 },
			rounds,
			medianMicrosecondsPerLookup: {
				uncachedRepeatedSameQuery: Number((median(samples.uncachedRepeated) * 1000).toFixed(2)),
				preparedRepeatedWarmSameQuery: Number((medianWarmRepeated * 1000).toFixed(2)),
				uncachedUniqueSample: Number((median(samples.uncachedUnique) * 1000).toFixed(2)),
				preparedUniqueSample: Number((median(samples.preparedUnique) * 1000).toFixed(2)),
				preparedColdCandidateBuildAndFirstQuery: Number((medianCold * 1000).toFixed(2)),
			},
			medianSaveMilliseconds: Object.fromEntries(
				Object.entries(samples)
					.filter(([key]) => key.startsWith("save"))
					.map(([key, values]) => [key, Number(median(values).toFixed(2))]),
			),
			peakSaveLookupConcurrency: { unbounded: unboundedPeak, bounded: boundedPeak },
			speedupSameWorkload: {
				repeatedWarmVsUncached: Number((median(samples.uncachedRepeated) / medianWarmRepeated).toFixed(2)),
				uniquePreparedVsUncached: Number((median(samples.uncachedUnique) / median(samples.preparedUnique)).toFixed(2)),
				localSavePreparationVsUncached: Number((median(samples.saveUncachedLocalResolver) / median(samples.savePreparedLocalResolver)).toFixed(2)),
			},
		},
		null,
		2,
	),
);
