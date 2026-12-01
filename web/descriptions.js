// Your own preset descriptions. TERRA's 32-byte record has no room for text, so they live in the editor
// (browser storage, plus a file next to every backup), keyed by the preset's exact bytes: a description
// follows a preset that moves to another slot, and is gone when the slot is overwritten.

import { toHex } from "./terra.js";

export const FORMAT = "terra-editor descriptions";

export const descriptionKey = (record) => toHex(record);

/** The file written next to a backup .smp. */
export function exportDescriptions(map) {
  return JSON.stringify({ format: FORMAT, version: 1, descriptions: map }, null, 1);
}

/** Parse an exported file; throws on anything else. Returns { key: text } with valid keys and texts only. */
export function importDescriptions(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("not a descriptions file (no JSON)");
  }
  if (data?.format !== FORMAT || typeof data.descriptions !== "object" || data.descriptions === null) {
    throw new Error("not a TERRA editor descriptions file");
  }
  const out = {};
  for (const [key, value] of Object.entries(data.descriptions)) {
    if (/^[0-9a-f]{64}$/.test(key) && typeof value === "string" && value.trim()) out[key] = value.trim();
  }
  return out;
}
