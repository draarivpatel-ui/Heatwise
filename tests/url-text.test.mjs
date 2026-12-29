import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { codePointSlice } from "../js/text-utils.js";

test("shared place names are capped by code point, never inside an emoji surrogate pair", () => {
  const input = "x".repeat(79) + "😀 trailing";
  const out = codePointSlice(input, 80);
  assert.equal(out, "x".repeat(79) + "😀");
  assert.equal([...out].length, 80);
  assert.equal(codePointSlice(input, 79), "x".repeat(79));
  const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  assert.match(app, /codePointSlice\(rawName, 80\)/);
});
