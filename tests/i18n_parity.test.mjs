import test from "node:test";
import assert from "node:assert/strict";
import { en } from "../src/locales/en.ts";
import { zhCn } from "../src/locales/zh-cn.ts";

const placeholders = (value) => [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

test("English and Simplified Chinese messages have identical non-empty keys and placeholders", () => {
  assert.deepEqual(Object.keys(zhCn).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) {
    assert.ok(en[key].trim(), `${key} English message is empty`);
    assert.ok(zhCn[key].trim(), `${key} Chinese message is empty`);
    assert.deepEqual(placeholders(zhCn[key]), placeholders(en[key]), `${key} placeholders differ`);
  }
});
