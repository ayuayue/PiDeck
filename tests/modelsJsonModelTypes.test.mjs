/**
 * pi 1.11.0 models.json 新契约：`type: "image" | "classifier"` 模型条目与
 * `imageModelOverrides` / `classifierModelOverrides` 映射。
 *
 * 跨模块消费口径的运行时断言：
 * - 模型身份按 (type, id) 区分（同 id 的 chat 与 classifier 可共存）；
 * - 聊天专用入口（模型选择器兜底、hiddenModels/modelThinkingLevels 孤儿清理、
 *   enabledModels/defaultModel 候选、能力补全、DSH 迁移）只认 chat；
 * - 只表达聊天模型的写入方（DSH 迁移）保留 pi 侧已有的非聊天条目。
 * 其余行为在 configValidateModels / modelListCache / piProxyUnlistedProviders /
 * modelsTransfer / providerMigration / modelSpecAutoFill / addProviderDraft 的针对性用例里。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const { normalizeModelType, isChatModel, modelIdentityKey, mergeModelsKeepingNonChat } = loadTsCommonJs("src/shared/modelType.ts");
const { modelIdIndex } = loadTsCommonJs("src/renderer/src/config/configModal/modelIdIndex.ts");
const { chatModels, collectChatModelRecords } = loadTsCommonJs("src/renderer/src/config/settingsModelCandidates.ts");

test("shared/modelType: type 归一化与 (type,id) 身份键", () => {
	assert.equal(normalizeModelType(undefined), "chat");
	assert.equal(normalizeModelType("chat"), "chat");
	assert.equal(normalizeModelType("image"), "image");
	assert.equal(normalizeModelType("classifier"), "classifier");
	assert.equal(isChatModel({ id: "a" }), true);
	assert.equal(isChatModel({ id: "a", type: "chat" }), true);
	assert.equal(isChatModel({ id: "a", type: "image" }), false);
	assert.equal(isChatModel({ id: "a", type: "classifier" }), false);
	// chat 沿用 id（既有 choice / 设置键形状不变），非 chat 带类型前缀
	assert.equal(modelIdentityKey({ id: "shared" }), "shared");
	assert.equal(modelIdentityKey({ id: "shared", type: "classifier" }), "classifier:shared");
	assert.equal(modelIdentityKey({ id: "img", type: "image" }), "image:img");
});

test("mergeModelsKeepingNonChat: 保留已有 image/classifier，同 (type,id) 以新条目为准，旧 chat 被替换", () => {
	const existing = [{ id: "old-chat" }, { id: "shared", type: "image", api: "old-image" }, { id: "cls-1", type: "classifier", api: "typesafe-system-one", contextWindow: 32768 }];
	const merged = mergeModelsKeepingNonChat([{ id: "chat-1" }, { id: "shared", type: "image", api: "new-image" }], existing);
	assert.deepEqual(plain(merged), [{ id: "chat-1" }, { id: "shared", type: "image", api: "new-image" }, { id: "cls-1", type: "classifier", api: "typesafe-system-one", contextWindow: 32768 }]);
});

test("modelIdIndex 只收 chat 模型（同 id 的 classifier/image 不保留孤儿键）", () => {
	const index = modelIdIndex({
		relay: {
			models: [{ id: "shared" }, { id: "shared", type: "classifier" }, { id: "img", type: "image" }, { id: "chat2", type: "chat" }],
		},
	});
	assert.deepEqual([...index.get("relay")], ["shared", "chat2"]);
});

test("settingsModelCandidates: chatModels 与 collectChatModelRecords 只收 chat（含显式 type: chat）", () => {
	assert.deepEqual(plain(chatModels([{ id: "a" }, { id: "b", type: "classifier" }, { id: "c", type: "image" }, { id: "d", type: "chat" }]).map((model) => model.id)), ["a", "d"]);
	const records = collectChatModelRecords(
		{
			providers: {
				relay: { models: [{ id: "shared" }, { id: "shared", type: "classifier" }, { id: "chat-explicit", type: "chat", name: "Explicit" }, { id: "img", type: "image" }] },
			},
		},
		{ relay: [{ id: "discovered" }], other: [{ id: "d2", name: "D2" }] },
	);
	assert.deepEqual(plain(records), [
		{ id: "shared", provider: "relay", fullKey: "relay/shared" },
		{ id: "chat-explicit", provider: "relay", name: "Explicit", fullKey: "relay/chat-explicit" },
		{ id: "discovered", provider: "relay", fullKey: "relay/discovered" },
		{ id: "d2", provider: "other", name: "D2", fullKey: "other/d2" },
	]);
});
