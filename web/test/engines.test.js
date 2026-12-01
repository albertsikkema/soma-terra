import assert from "node:assert/strict";
import { test } from "node:test";

import { ENGINES, GROUPS, LOW_RATE, decodeEngine, engineLeds, engineName, engineValue } from "../engines.js";
import { DemoTerra, SYNTHETIC_PRESET } from "../demo.js";
import { Session, withSound } from "../session.js";
import { decodePreset, encodePreset } from "../terra.js";

test("32 engines cover every combination of the five non-low-rate bits", () => {
  assert.equal(ENGINES.length, 32);
  const values = ENGINES.map((e) => e.value).sort((a, b) => a - b);
  const expected = [...Array(64).keys()].filter((v) => !(v & LOW_RATE));
  assert.deepEqual(values, expected);
});

test("single LEDs read back on the owner's TERRA as 2, 8, 1, 32, 16", () => {
  // middle-left, middle-right, bottom-left, bottom-middle, bottom-right (2026-12-01)
  assert.equal(engineValue(1, 1), 2); // Experimental 1
  assert.equal(engineValue(2, 1), 8); // Bass 1
  assert.equal(engineValue(0, 2), 1); // Polyphonic 2
  assert.equal(engineValue(0, 3), 32); // Polyphonic 3
  assert.equal(engineValue(0, 5), 16); // Polyphonic 5
  assert.equal(engineValue(0, 1, true), LOW_RATE);
});

test("engine values follow the manual's page order and decode back", () => {
  for (const e of ENGINES) {
    assert.equal(engineValue(e.group, e.index), e.value);
    for (const low of [false, true]) {
      const d = decodeEngine(engineValue(e.group, e.index, low));
      assert.equal(d.engine, e);
      assert.equal(d.lowRate, low);
    }
  }
  assert.equal(engineName(50), "Experimental 7"); // the owner's preset
  assert.equal(decodeEngine(50).engine.tagline, "FM madness controlled by the Gyroscope.");
  assert.equal(engineName(50 | LOW_RATE), "Experimental 7 · low rate");
});

test("every engine has a tagline, A-D, = and * from the manual", () => {
  for (const e of ENGINES) {
    assert.ok(e.tagline.length > 10, `${GROUPS[e.group].name} ${e.index} tagline`);
    for (const k of ["A", "B", "C", "D", "=", "*"]) assert.ok(e.controls[k], `${GROUPS[e.group].name} ${e.index} ${k}`);
    assert.ok(e.voices);
  }
});

test("LEDs mirror the panel: middle row = group, bottom row = algorithm", () => {
  assert.deepEqual(engineLeds(engineValue(3, 8, true)), { top: true, middle: [true, true], bottom: [true, true, true] });
  assert.deepEqual(engineLeds(engineValue(1, 7)), { top: false, middle: [true, false], bottom: [false, true, true] });
});

test("an engine change touches only byte 24 bits 0-5", () => {
  const base = encodePreset({ ...SYNTHETIC_PRESET, engine: 5, echo: true, variation: 0b101011, gyroSensitivity: 6 });
  const out = withSound(base, SYNTHETIC_PRESET.knobs, 50);
  const p = decodePreset(out);
  assert.equal(p.engine, 50);
  assert.equal(out[24] & 0xc0, base[24] & 0xc0); // echo and variation bit 0 kept
  assert.equal(out[25], base[25]); // variation bits 5:1 and gyro kept
  assert.deepEqual([...out.subarray(0, 24)], [...base.subarray(0, 24)]);
  assert.deepEqual(withSound(base, SYNTHETIC_PRESET.knobs), base); // no engine given: unchanged
});

test("Apply sound sends the engine to the live preset", async () => {
  const device = new DemoTerra();
  const s = new Session(device, 50);
  await s.read();
  await s.applySound(SYNTHETIC_PRESET.knobs, engineValue(2, 4));
  assert.equal(decodePreset(device.live).engine, engineValue(2, 4));
  assert.equal(decodePreset(s.device).engine, engineValue(2, 4));
});
