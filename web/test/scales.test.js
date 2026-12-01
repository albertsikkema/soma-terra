import assert from "node:assert/strict";
import { test } from "node:test";

import { LAYOUTS, SCALES, degreeName, describeScale, layoutFits, layoutNotes } from "../scales.js";

const shape = (notes) => notes.map((n) => n - notes[0]);

test("SOMA classic harmonic minor matches the most common factory layout", () => {
  // TERRA_0.smp, 11 presets, e.g. bank 1 preset 1: root A (raw 33).
  assert.deepEqual(layoutNotes(33, "Harmonic minor", "classic"), [33, 36, 40, 41, 44, 45, 47, 48, 50, 52, 56, 57]);
});

test("SOMA classic matches learnterra.app's documented tables", () => {
  // learnterra.app: Major C4 E4 G4 A4 B4 C5 D5 E5 F5 G5 B5 C6; Dorian C4 Eb4 G4 A4 Bb4 C5 D5 Eb5 F5 G5 Bb5 C6
  assert.deepEqual(shape(layoutNotes(48, "Major", "classic")), [0, 4, 7, 9, 11, 12, 14, 16, 17, 19, 23, 24]);
  assert.deepEqual(shape(layoutNotes(48, "Dorian", "classic")), [0, 3, 7, 9, 10, 12, 14, 15, 17, 19, 22, 24]);
});

test("ascending, stacked thirds and bass + melody", () => {
  assert.deepEqual(shape(layoutNotes(48, "Major", "ascending")), [0, 2, 4, 5, 7, 9, 11, 12, 14, 16, 17, 19]);
  assert.deepEqual(shape(layoutNotes(48, "Minor pentatonic", "ascending")), [0, 3, 5, 7, 10, 12, 15, 17, 19, 22, 24, 27]);
  assert.deepEqual(shape(layoutNotes(48, "Major", "thirds")).slice(0, 4), [0, 4, 7, 11]); // C E G B
  assert.deepEqual(shape(layoutNotes(48, "Major", "bass")), [0, 5, 7, 9, 12, 14, 16, 17, 19, 21, 23, 24]);
  assert.deepEqual(shape(layoutNotes(48, "Chromatic", "ascending")), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
});

test("every scale has 12 notes in every layout that fits, strictly rising except bass + melody", () => {
  for (const scale of Object.keys(SCALES)) {
    for (const id of Object.keys(LAYOUTS)) {
      if (!layoutFits(id, scale)) {
        assert.throws(() => layoutNotes(48, scale, id), /7-note/);
        continue;
      }
      const notes = layoutNotes(48, scale, id);
      assert.equal(notes.length, 12);
      assert.equal(notes[0], 48, `${scale}/${id} starts on the root`);
      if (id !== "bass") assert.ok(notes.every((n, i) => i === 0 || n > notes[i - 1]), `${scale}/${id} rises`);
    }
  }
});

test("7-note-only layouts are offered only for 7-note scales", () => {
  assert.ok(layoutFits("classic", "Dorian"));
  assert.ok(!layoutFits("classic", "Major pentatonic"));
  assert.ok(!layoutFits("bass", "Chromatic"));
  assert.ok(layoutFits("ascending", "Blues"));
});

test("degree names relative to sensor 1", () => {
  const degrees = (notes) => notes.map((n) => degreeName(n, notes[0]));
  assert.deepEqual(degrees(layoutNotes(48, "Major", "ascending")).slice(0, 8), ["1", "2", "3", "4", "5", "6", "7", "1"]);
  assert.deepEqual(degrees(layoutNotes(33, "Harmonic minor", "classic")),
    ["1", "♭3", "5", "♭6", "7", "1", "2", "♭3", "4", "5", "7", "1"]);
  assert.equal(degreeName(47, 48), "7"); // below the root wraps around
  assert.equal(degreeName(54, 48), "♭5");
});

test("describeScale recognises the scale menu's own layouts", () => {
  for (const scale of Object.keys(SCALES).filter((s) => s !== "Chromatic")) {
    const layout = layoutFits("classic", scale) ? "classic" : "ascending";
    assert.equal(describeScale(layoutNotes(45, scale, layout)), scale, `${scale} / ${layout}`);
  }
  assert.equal(describeScale(layoutNotes(48, "Chromatic", "ascending")), "custom");
  // the most common factory layout (bank 1, preset 1 of TERRA_0.smp)
  assert.equal(describeScale([33, 36, 40, 41, 44, 45, 47, 48, 50, 52, 56, 57]), "Harmonic minor");
  assert.equal(describeScale([48, 50, 52, 55, 57, 60, 62, 64, 67, 69, 72, 74]), "Major pentatonic"); // fewest notes wins
});

test("notes outside 0..127 are refused", () => {
  assert.throws(() => layoutNotes(110, "Major", "classic"), /outside 0\.\.127/);
  assert.throws(() => layoutNotes(-1, "Major", "classic"), /outside/);
  assert.throws(() => layoutNotes(48, "Nope", "classic"), /unknown scale/);
});
