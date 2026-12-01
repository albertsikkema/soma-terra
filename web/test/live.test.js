import assert from "node:assert/strict";
import { test } from "node:test";

import { DYNAMIC_CC, KNOB_CC, MIDI_QUIET_MS, byteToCc, midiOutLooksOff, ccToByte, parseChannelMessage, playedSensors, updateHeld } from "../live.js";

test("knob CCs map to the six preset knobs as midi_out_pump sends them", () => {
  assert.deepEqual(Object.keys(KNOB_CC).map(Number), [102, 103, 104, 105, 106, 107]);
  assert.deepEqual(Object.values(KNOB_CC).sort(), [0, 1, 2, 3, 4, 5]);
  assert.equal(KNOB_CC[102], 5); // Param. Release, byte 31
  assert.equal(KNOB_CC[107], 4); // FX Mix, byte 30
});

test("dynamic sensors A-D use CC 16-19, separate from the knob CCs", () => {
  assert.deepEqual(DYNAMIC_CC, { 16: 0, 17: 1, 18: 2, 19: 3 });
  assert.ok(Object.keys(DYNAMIC_CC).every((cc) => !(cc in KNOB_CC)));
});

test("a CC estimate is within 2 of the preset byte for every value", () => {
  for (let byte = 0; byte <= 255; byte++) {
    const cc = byteToCc(byte); // firmware: trunc(0.1 + f * 127), f = byte / 255
    assert.ok(cc >= 0 && cc <= 127);
    assert.ok(Math.abs(ccToByte(cc) - byte) <= 2, `byte ${byte} -> cc ${cc} -> ${ccToByte(cc)}`);
  }
  assert.equal(ccToByte(0), 0);
  assert.equal(ccToByte(127), 255);
});

test("channel messages parse; others are ignored", () => {
  assert.deepEqual(parseChannelMessage([0xb4, 107, 64]), { type: "cc", channel: 4, a: 107, b: 64 });
  assert.equal(parseChannelMessage([0x95, 72, 127]).type, "noteon");
  assert.equal(parseChannelMessage([0x95, 72, 0]).type, "noteoff"); // velocity 0 = note off
  assert.equal(parseChannelMessage([0x85, 72, 0]).type, "noteoff");
  assert.equal(parseChannelMessage([0xd5, 40]), null); // channel pressure
  assert.equal(parseChannelMessage([0xe5, 0, 64]), null); // pitch bend
});

const PRESET = { notes: [34, 36, 41, 46, 45, 47, 48, 52, 55, 57, 59, 60], pitchShifter: 0 };
const msg = (bytes) => parseChannelMessage(bytes);

test("held notes light the sensors that send them, only when the mapping is known", () => {
  const held = new Map([["4:72", 1]]);
  assert.deepEqual([...playedSensors(held, PRESET)], [11]); // raw 60 is sent as 72 (hardware-checked)
  assert.deepEqual([...playedSensors(new Map([["4:61", 1]]), PRESET)], []);
  assert.deepEqual([...playedSensors(held, { ...PRESET, pitchShifter: 4 })], [11]); // a pitch-shifter table doesn't matter
  const twice = { ...PRESET, notes: [60, 60, ...PRESET.notes.slice(2)] };
  assert.deepEqual([...playedSensors(held, twice)], [0, 1, 11]);
});

test("a note-off clears its note even after the scale changed (no hanging sensor)", () => {
  const held = new Map();
  updateHeld(held, msg([0x95, 72, 127])); // sensor 12 played
  const retuned = { ...PRESET, notes: [...PRESET.notes.slice(0, 11), 61] }; // scale changed while held
  assert.deepEqual([...playedSensors(held, retuned)], []);
  updateHeld(held, msg([0x95, 72, 0])); // note-off arrives for the old note
  assert.equal(held.size, 0);
  assert.deepEqual([...playedSensors(held, PRESET)], []);
});

test("a note-off recomputed from the new tuning still releases the voice on its channel", () => {
  // midi_out_pump computes the note-off from the current tuning: after a retune it names another note.
  const held = new Map();
  updateHeld(held, msg([0x95, 72, 127])); // voice on channel 6: note 72
  updateHeld(held, msg([0x96, 50, 127])); // another voice, channel 7
  updateHeld(held, msg([0x85, 73, 0])); // retuned: note-off for 73 on channel 6
  assert.deepEqual([...held.keys()], ["6:50"]);
  updateHeld(held, msg([0x85, 99, 0])); // channel 6 holds nothing now: ignored
  assert.deepEqual([...held.keys()], ["6:50"]);
});

test("held notes count overlapping note-ons; all notes off clears", () => {
  const held = new Map();
  updateHeld(held, msg([0x92, 60, 100]));
  updateHeld(held, msg([0x93, 60, 100])); // same note on another MPE channel
  updateHeld(held, msg([0x82, 60, 0]));
  // still held on channel 3; sensors 1 and 7 both store 48, so both send 60 and both light
  assert.deepEqual([...playedSensors(held, { ...PRESET, notes: [48, ...PRESET.notes.slice(1)] })], [0, 6]);
  updateHeld(held, msg([0x93, 60, 0]));
  assert.equal(held.size, 0);
  updateHeld(held, msg([0x90, 64, 1]));
  assert.equal(updateHeld(held, msg([0xb0, 123, 0])), true);
  assert.equal(held.size, 0);
  assert.equal(updateHeld(held, msg([0xb0, 107, 9])), false); // a knob CC isn't a note message
});

test("MIDI output looks off when a re-read finds a turned knob but no MIDI came in", () => {
  const before = [10, 20, 30, 40, 50, 60], turned = [10, 20, 99, 40, 50, 60], now = 100000;
  assert.equal(midiOutLooksOff(before, turned, 0, now), true); // nothing ever received
  assert.equal(midiOutLooksOff(before, turned, now - MIDI_QUIET_MS - 1, now), true);
  assert.equal(midiOutLooksOff(before, turned, now - 500, now), false); // its CC just arrived: output is on
  assert.equal(midiOutLooksOff(before, before.slice(), 0, now), false); // no knob moved: nothing to judge
});
