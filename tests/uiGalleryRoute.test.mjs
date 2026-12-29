import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { isUiGallerySearch } = loadTsCommonJs("src/renderer/src/utils/uiGalleryMode.ts");

test("isUiGallerySearch returns true only when ui-gallery query param equals 1", () => {
	assert.equal(isUiGallerySearch("?ui-gallery=1"), true);
	assert.equal(isUiGallerySearch("?foo=bar&ui-gallery=1"), true);
	assert.equal(isUiGallerySearch("?ui-gallery=0"), false);
	assert.equal(isUiGallerySearch("?mini-overlay=1"), false);
	assert.equal(isUiGallerySearch(""), false);
});
