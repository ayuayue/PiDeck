import assert from "node:assert/strict";
import test, { describe } from "node:test";

import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const placementModule = loadTsCommonJs("src/shared/sessionStatusPlacement.ts");
const { DEFAULT_SESSION_STATUS_PLACEMENT, parseSessionStatusPlacement, placementOnlyInOverview } = placementModule;

/** 会话状态显示策略（shared/sessionStatusPlacement.ts）：composer（默认，两处都显示）/ overview-only（仅概要），解析容错。 */
describe("parseSessionStatusPlacement", () => {
	test("合法值原样返回，旧 sidebar 迁移为 overview-only", () => {
		assert.equal(parseSessionStatusPlacement("overview-only"), "overview-only");
		assert.equal(parseSessionStatusPlacement("sidebar"), "overview-only");
		assert.equal(parseSessionStatusPlacement("composer"), "composer");
	});

	test("缺省/坏值回落默认 composer（旧 settings.json 无此字段）", () => {
		assert.equal(DEFAULT_SESSION_STATUS_PLACEMENT, "composer");
		for (const raw of [undefined, null, "", "top", "right", "Sidebar", 1, {}, []]) {
			assert.equal(parseSessionStatusPlacement(raw), "composer", `raw=${JSON.stringify(raw)}`);
		}
	});

	test("已移除的 both（开发期存过）按默认 composer 处理", () => {
		assert.equal(parseSessionStatusPlacement("both"), "composer");
	});
});

describe("装配判定", () => {
	test("仅 overview-only 隐藏输入框上方的待办 / 子代理条", () => {
		assert.equal(placementOnlyInOverview("overview-only"), true);
		assert.equal(placementOnlyInOverview("composer"), false);
	});
});
