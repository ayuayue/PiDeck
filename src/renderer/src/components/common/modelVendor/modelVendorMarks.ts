import type { ModelVendorBrand, ModelVendorMark } from "./modelVendorBrand";
import { MODEL_VENDOR_MARKS_ATOG } from "./modelVendorMarks.aToG";
import { MODEL_VENDOR_MARKS_HTON } from "./modelVendorMarks.hToN";
import { MODEL_VENDOR_MARKS_OTOZ } from "./modelVendorMarks.oToZ";

/**
 * 全部厂商图标：按品牌 id 字母序拆成三份 vendored 数据，这里合并成一张完整表。
 * 类型上不能直接由三份 Partial 推出「每个品牌都有图标」，所以用断言收口；
 * 完整性由 `tests/modelVendorBrand.test.mjs` 在运行时守住（缺一个品牌测试就红）。
 */
export const MODEL_VENDOR_MARKS = { ...MODEL_VENDOR_MARKS_ATOG, ...MODEL_VENDOR_MARKS_HTON, ...MODEL_VENDOR_MARKS_OTOZ } as Record<ModelVendorBrand, ModelVendorMark>;
