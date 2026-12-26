import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { resolveModelSpecFromCatalogs, resolveModelSpecFromCatalogsUncached } = loadTsCommonJs("src/main/pi/modelCapabilityResolver.ts");
const { buildPiAiCatalogIndex, loadPiAiCatalogEntries, piAiCatalogEntryType } = loadTsCommonJs("src/main/pi/piAiBuiltinCatalog.ts");

const entries = loadPiAiCatalogEntries();
const chatEntries = entries.filter((entry) => piAiCatalogEntryType(entry) === "chat" && entry.provider?.trim() && entry.id.trim());
const index = buildPiAiCatalogIndex(entries);

test("real catalog cached resolver matches uncached results for provider, relay, path, aliases and unknowns", () => {
	assert.ok(chatEntries.length > 100, `expected substantial real catalog, got ${chatEntries.length}`);
	const inputs = [];
	for (const entry of chatEntries) {
		inputs.push({ providerName: entry.provider.trim(), modelId: entry.id });
		const slash = entry.id.lastIndexOf("/");
		if (slash >= 0 && slash < entry.id.length - 1) inputs.push({ providerName: "relay", modelId: entry.id.slice(slash + 1) });
		if (entry.name) inputs.push({ providerName: "relay", modelId: entry.name, modelName: entry.name });
	}
	inputs.push({ providerName: "relay", modelId: "deepseek-ai/DeepSeek-V4.1-Flash" }, { providerName: "relay", modelId: "deepseek-v4.1-flash-latest" }, { providerName: "relay", modelId: "unknown-model-never-in-catalog-78231" });
	for (const input of inputs) {
		assert.equal(JSON.stringify(resolveModelSpecFromCatalogs(input, index)), JSON.stringify(resolveModelSpecFromCatalogsUncached(input, index)), `${input.providerName}/${input.modelId}`);
	}
});

test("Kimi 3.2 Flash 连写、路径和显示名采用同一目录规格，不误配 K3 或其他变体", () => {
	const lookup = (modelId, modelName) => resolveModelSpecFromCatalogs({ providerName: "relay", modelId, modelName }, index);
	const canonical = lookup("kimi-k3.2-flash");
	assert.match(canonical.matchedId, /kimi-k3\.2-flash$/i);
	for (const id of ["kimi3.2flash", "Kimi 3.2 Flash", "relay/kimi-3.2-flash", "kimi-k3.2flash"]) {
		const spec = lookup(id);
		assert.equal(spec?.matchedId, canonical.matchedId, id);
		assert.equal(spec.maxTokens, canonical.maxTokens);
		assert.deepEqual(spec.thinkingLevelMap, canonical.thinkingLevelMap);
	}
	assert.equal(lookup("route-abc", "Kimi3.2Flash")?.matchedId, canonical.matchedId);
	assert.equal(lookup("kimi3.2flash-vision"), null);
	assert.equal(lookup("kimi3.2flashlight"), null);
	assert.equal(lookup("kimi3.2pro"), null);
});

test("catalog object identity scopes cache and replacement index refreshes capabilities", () => {
	const first = buildPiAiCatalogIndex([{ provider: "provider", id: "cache-check", contextWindow: 1000 }]);
	const second = buildPiAiCatalogIndex([{ provider: "provider", id: "cache-check", contextWindow: 2000 }]);
	assert.equal(resolveModelSpecFromCatalogs({ providerName: "relay", modelId: "cache-check" }, first)?.contextWindow, 1000);
	assert.equal(resolveModelSpecFromCatalogs({ providerName: "relay", modelId: "cache-check" }, second)?.contextWindow, 2000);
});

test("overlay invalidation, directory switching and test reset replace the resolver preparation snapshot", () => {
	let capacity = 1000;
	const artifact = () => JSON.stringify({ schemaVersion: 2, entries: [{ provider: "provider", id: "cache-check", contextWindow: capacity }] });
	const catalog = loadTsCommonJs("src/main/pi/piAiBuiltinCatalog.ts", {
		stubs: {
			"node:fs": {
				existsSync: () => true,
				readFileSync: (path) =>
					String(path).endsWith("manifest.json")
						? JSON.stringify({
								schemaVersion: 2,
								catalogSha256: createHash("sha256").update(artifact()).digest("hex"),
								entryCount: 1,
								source: { packageName: "@earendil-works/pi-ai", packageVersion: "1.0.0-test", dataSha256: "b".repeat(64), fileCount: 1 },
							})
						: artifact(),
			},
		},
	});
	const { resolveModelSpecFromCatalogs: resolve } = loadTsCommonJs("src/main/pi/modelCapabilityResolver.ts", { stubs: { "./piAiBuiltinCatalog": catalog } });
	const query = { providerName: "relay", modelId: "cache-check" };
	catalog.setPiAiCatalogUserDataDir("overlay-one");
	const first = catalog.getPiAiCatalogIndex();
	assert.equal(resolve(query, first)?.contextWindow, 1000);
	capacity = 2000;
	assert.equal(resolve(query, catalog.getPiAiCatalogIndex())?.contextWindow, 1000, "uninvalidated catalog is a stable snapshot");
	catalog.invalidatePiAiCatalogIndex();
	const second = catalog.getPiAiCatalogIndex();
	assert.notEqual(second, first);
	assert.equal(resolve(query, second)?.contextWindow, 2000);
	capacity = 3000;
	catalog.setPiAiCatalogUserDataDir("overlay-two");
	assert.equal(resolve(query, catalog.getPiAiCatalogIndex())?.contextWindow, 3000);
	catalog.resetPiAiCatalogIndexForTests(catalog.buildPiAiCatalogIndex([{ provider: "provider", id: "cache-check", contextWindow: 4000 }]));
	assert.equal(resolve(query, catalog.getPiAiCatalogIndex())?.contextWindow, 4000);
	catalog.resetPiAiCatalogIndexForTests();
	assert.equal(resolve(query, catalog.getPiAiCatalogIndex())?.contextWindow, 3000);
	assert.equal(resolve(query, first)?.contextWindow, 1000, "old callers keep their own snapshot without contaminating the new index");
});
