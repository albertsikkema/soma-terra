// Every case comes from the Python codecs (tools/make_vectors.py); the JS must match byte for byte.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  buildReply, buildRequest, decodePreset, decodeSmp, encodePreset, encodeSmp, fromHex, pack7,
  parseReply, parseRequest, stm32Crc, toHex, unpack7,
} from "../terra.js";

const V = JSON.parse(readFileSync(new URL("../vectors.json", import.meta.url)));

test("pack7 and unpack7 match Python", () => {
  for (const { data, packed } of V.pack7) {
    assert.equal(toHex(pack7(fromHex(data))), packed);
    assert.equal(toHex(unpack7(fromHex(packed))), data);
  }
});

test("unpack7 rejects what Python rejects", () => {
  for (const bad of V.unpack7_errors) assert.throws(() => unpack7(fromHex(bad)));
});

test("STM32 CRC matches Python", () => {
  for (const { data, crc } of V.crc) assert.equal(stm32Crc(fromHex(data)), crc);
});

test(".smp containers match Python and round-trip", () => {
  for (const { kind, payload, blob } of V.smp) {
    assert.equal(toHex(encodeSmp(kind, fromHex(payload))), blob);
    const out = decodeSmp(fromHex(blob));
    assert.equal(out.kind, kind);
    assert.equal(toHex(out.payload), payload);
  }
});

test(".smp decoding rejects what Python rejects (header, kind, size, CRC)", () => {
  for (const bad of V.smp_errors) assert.throws(() => decodeSmp(fromHex(bad)));
});

test("preset fields match Python and re-encode to the same bytes", () => {
  for (const { record, fields } of V.presets) {
    assert.deepEqual(decodePreset(fromHex(record)), fields);
    assert.equal(toHex(encodePreset(fields)), record);
  }
});

test("encodePreset rejects out-of-range fields", () => {
  const ok = V.presets[2].fields;
  for (const change of [{ engine: 64 }, { variation: -1 }, { gyroSensitivity: 8 }, { pitchShifter: 4096 },
    { notes: Array(12).fill(128) }, { microtune: Array(12).fill(128) }, { knobs: Array(6).fill(256) },
    { knobs: Array(5).fill(0) }, { notes: Array(12).fill(1.5) }]) {
    assert.throws(() => encodePreset({ ...ok, ...change }), /invalid preset fields/);
  }
});

test("requests match Python and parse back", () => {
  for (const { command, bank, preset, data, message } of V.requests) {
    assert.equal(toHex(buildRequest(command, bank, preset, fromHex(data))), message);
    const req = parseRequest(fromHex(message));
    assert.deepEqual([req.command, req.bank, req.preset, toHex(req.data)], [command, bank, preset, data]);
  }
});

test("buildRequest rejects bad addresses and commands", () => {
  for (const [bank, preset] of [[6, 0], [-1, 0], [0, 16], [0, 0x7e]]) assert.throws(() => buildRequest(6, bank, preset));
  assert.throws(() => buildRequest(0x0c, 0, 0));
});

test("replies parse like Python", () => {
  for (const { message, command, bank, preset, ok, data } of V.replies) {
    const r = parseReply(fromHex(message));
    assert.deepEqual([r.command, r.bank, r.preset, r.ok, toHex(r.data)], [command, bank, preset, ok, data]);
  }
  assert.equal(toHex(buildReply(9, 0x7f, 0x7f, true)), V.replies[1].message);
});

test("malformed frames are rejected", () => {
  for (const hex of ["f07e54455206000007f7", "f07e54455206000006", "f07e41424306000006f7", "f07e545206f7"]) {
    assert.throws(() => parseRequest(fromHex(hex)));
  }
  assert.throws(() => parseReply(fromHex("f07e54455207010202f7")), /ack/);
});
