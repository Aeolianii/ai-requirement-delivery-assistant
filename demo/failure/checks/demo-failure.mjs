import assert from "node:assert/strict";
import { test } from "node:test";

test("故障演示：复核开关尚未启用", () => {
  const reviewEnabled = false;
  assert.equal(reviewEnabled, true, "预设故障：复核开关未启用");
});