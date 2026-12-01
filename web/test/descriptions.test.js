import assert from "node:assert/strict";
import { test } from "node:test";

import { descriptionKey, exportDescriptions, importDescriptions } from "../descriptions.js";

const record = Uint8Array.from({ length: 32 }, (_, i) => i * 7);

test("a description is keyed by the record's exact bytes", () => {
  const key = descriptionKey(record);
  assert.match(key, /^[0-9a-f]{64}$/);
  const other = record.slice();
  other[31] ^= 1; // one knob byte different: another preset
  assert.notEqual(descriptionKey(other), key);
});

test("export and import round-trip", () => {
  const map = { [descriptionKey(record)]: "dark drone for the intro" };
  assert.deepEqual(importDescriptions(exportDescriptions(map)), map);
});

test("import refuses other files and drops invalid entries", () => {
  assert.throws(() => importDescriptions("not json"), /no JSON/);
  assert.throws(() => importDescriptions(JSON.stringify({ descriptions: {} })), /not a TERRA editor/);
  const mixed = JSON.stringify({ format: "terra-editor descriptions", version: 1, descriptions: {
    [descriptionKey(record)]: "  keep  ", short: "bad key", ["a".repeat(64)]: "   ", ["b".repeat(64)]: 5,
  } });
  assert.deepEqual(importDescriptions(mixed), { [descriptionKey(record)]: "keep" });
});
