import assert from "node:assert/strict";
import { test } from "node:test";

import { BOARD_KNOBS, renderBoard } from "../board.js";

const view = (over = {}) => ({
  dim: false,
  notes: Array.from({ length: 12 }, (_, i) => ({ title: `Sensor ${i + 1}`, note: null, edited: false, selected: false, unknown: false })),
  knobs: Array.from({ length: 6 }, (_, k) => ({ name: `K${k}`, value: 10 * k, edited: false, selected: false, unknown: false })),
  ...over,
});
const count = (s, re) => (s.match(re) ?? []).length;

test("every editor knob appears exactly once on the board; the 5th knob is Volume, not editable", () => {
  assert.deepEqual(BOARD_KNOBS.filter((k) => k !== null).sort(), [0, 1, 2, 3, 4, 5]);
  assert.equal(BOARD_KNOBS[4], null);
  assert.deepEqual([BOARD_KNOBS[5], BOARD_KNOBS[6]], [3, 4]); // FX Time, FX Mix right of Volume
  const svg = renderBoard(view());
  assert.equal(count(svg, /data-knob="/g), 6);
  assert.equal(count(svg, /class="knob decor"/g), 1);
  assert.equal(count(svg, /data-note="/g), 12);
});

test("sensors and knobs are focusable controls, except before a read", () => {
  assert.equal(count(renderBoard(view()), /tabindex="0"/g), 18);
  const dim = renderBoard(view({ dim: true }));
  assert.equal(count(dim, /tabindex="0"/g), 0);
  assert.match(dim, /board-svg dim/);
});

test("every sensor shows its note name on the sensor, edited or not", () => {
  const notes = view().notes.map((n, i) => ({ ...n, note: ["A♯1", "C2", "F2"][i % 3] }));
  notes[8] = { ...notes[8], edited: true };
  const svg = renderBoard(view({ notes }));
  assert.equal(count(svg, /class="note-name"/g), 12);
  assert.match(svg, /class="sensor edited" data-note="8"[^]*?class="note-name">F2</);
  assert.equal(count(svg, /class="swirl"/g), 0); // the note replaces the swirl
  assert.equal(count(renderBoard(view()), /class="swirl"/g), 12); // before a read: swirls, no notes
  assert.equal(count(renderBoard(view()), /class="note-name"/g), 0);
});

test("sensor numbers are always engraved text, never pills", () => {
  const svg = renderBoard(view());
  assert.equal(count(svg, /class="engraving number"/g), 12);
  assert.equal(count(svg, /<rect/g), 0);
  const notes = view().notes;
  notes[2] = { ...notes[2], note: "F2", edited: true };
  const edited = renderBoard(view({ notes }));
  assert.equal(count(edited, /class="engraving number"/g), 12);
  // every sensor group closes before the next one opens
  for (const svg of [renderBoard(view()), edited]) {
    const groups = svg.match(/<g class="sensor[^]*?<\/g>/g);
    assert.equal(groups.length, 12);
    for (const g of groups) assert.equal(count(g, /data-note="/g), 1);
  }
});

test("scale degrees show in white circles, only where given", () => {
  assert.equal(count(renderBoard(view()), /class="degree"/g), 0);
  const notes = view().notes.map((n, i) => ({ ...n, degree: i < 3 ? ["1", "♭3", "5"][i] : null }));
  const svg = renderBoard(view({ notes }));
  assert.equal(count(svg, /class="degree"/g), 3);
  assert.match(svg, /<g class="degree"><circle cx="541" cy="618" r="13"\/><text x="541" y="623">♭3<\/text><\/g>/);
});

test("unknown sound shows a question mark instead of a value", () => {
  const knobs = view().knobs.map((k) => ({ ...k, unknown: true }));
  const svg = renderBoard(view({ knobs }));
  assert.equal(count(svg, /class="knob-label">[^<]*\?</g), 6);
  assert.match(svg, /class="arc unknown"/);
});

test("labels are escaped", () => {
  const notes = view().notes;
  notes[0] = { ...notes[0], title: 'a"<b>', note: "<x>" };
  const svg = renderBoard(view({ notes }));
  assert.ok(!svg.includes("<b>") && !svg.includes("<x>"));
});

test("dynamic sensors glow with their pressure, and only when pressed", () => {
  assert.equal(count(renderBoard(view()), /class="dyn-glow"/g), 0);
  const svg = renderBoard(view({ dynamic: [0, 127, 0, 40] }));
  assert.equal(count(svg, /class="dyn-glow"/g), 2);
  assert.match(svg, />B 127</);
  assert.match(svg, />D 40</);
  assert.match(svg, />A</);
});

test("only power and FX select have an LED dot (not S/E/L/G, tune, hold or pitch shift)", () => {
  const svg = renderBoard(view());
  assert.equal(count(svg, /class="led-dot"/g), 2);
  for (const [x, y] of [[490, 212], [667, 212], [448, 267], [705, 270], [535, 400], [495, 560], [520, 757], [450, 625], [508, 710]]) {
    assert.ok(!svg.includes(`cx="${x}" cy="${y}" r="3"`), `no LED dot at ${x},${y}`);
  }
});

test("FX select LED lights only when asked", () => {
  assert.equal(count(renderBoard(view()), /class="led fx"/g), 0);
  const svg = renderBoard(view({ fxLed: true }));
  assert.equal(count(svg, /class="led fx"/g), 1);
  assert.match(svg, /<circle cx="857" cy="300" r="19" fill="url\(#led\)" class="led fx"/);
  assert.match(svg, /FX select: LED on/);
});

test("power LED lights only when asked", () => {
  assert.equal(count(renderBoard(view()), /class="led power"/g), 0);
  const svg = renderBoard(view({ powerLed: true }));
  assert.match(svg, /<circle cx="295" cy="292" r="19" fill="url\(#led\)" class="led power"/);
  assert.match(svg, /Power: connected over MIDI/);
});

test("the LED triangle stays unlit; only power and FX select can light", () => {
  const svg = renderBoard(view({ fxLed: true, powerLed: true }));
  assert.equal(count(svg, /class="led /g), 2);
  for (const [x, y] of [[577, 205], [548, 252], [606, 252], [520, 302], [577, 302], [634, 302]]) {
    assert.ok(!svg.includes(`cx="${x}" cy="${y}" r="21"`), `no glow at ${x},${y}`);
  }
});
