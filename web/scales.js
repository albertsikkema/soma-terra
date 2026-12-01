// Scales and sensor layouts for the 12 note sensors. Pure: no DOM, no MIDI.
// A layout picks scale degrees (0 = root, counting up through the scale and into higher octaves) for
// sensors 1-12. "SOMA classic" is the pattern most factory presets use (harmonic minor: 19 of 69 in
// TERRA_0.smp), also documented by learnterra.app: lower octave 1 3 5 6 7, then 1 2 3 4 5 7 1 above.

export const SCALES = {
  "Major": [0, 2, 4, 5, 7, 9, 11],
  "Natural minor": [0, 2, 3, 5, 7, 8, 10],
  "Harmonic minor": [0, 2, 3, 5, 7, 8, 11],
  "Melodic minor": [0, 2, 3, 5, 7, 9, 11],
  "Dorian": [0, 2, 3, 5, 7, 9, 10],
  "Phrygian": [0, 1, 3, 5, 7, 8, 10],
  "Lydian": [0, 2, 4, 6, 7, 9, 11],
  "Mixolydian": [0, 2, 4, 5, 7, 9, 10],
  "Major pentatonic": [0, 2, 4, 7, 9],
  "Minor pentatonic": [0, 3, 5, 7, 10],
  "Blues": [0, 3, 5, 6, 7, 10],
  "Whole tone": [0, 2, 4, 6, 8, 10],
  "Hirajoshi": [0, 2, 3, 7, 8],
  "In": [0, 1, 5, 7, 8],
  "Chromatic": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

const seven = (degrees) => (scale) => (scale.length === 7 ? degrees : null);

export const LAYOUTS = {
  classic: {
    name: "SOMA classic",
    hint: "Like the factory presets: 1 3 5 6 7, then 1 2 3 4 5 7 1 an octave up (7-note scales)",
    degrees: seven([0, 2, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14]),
  },
  ascending: {
    name: "Ascending",
    hint: "Consecutive scale notes from the root",
    degrees: () => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  },
  thirds: {
    name: "Stacked thirds",
    hint: "Every other scale note: neighbouring sensors form chords",
    degrees: () => [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22],
  },
  bass: {
    name: "Bass + melody",
    hint: "Sensors 1-4: I IV V vi as bass, 5-12: the scale an octave up (7-note scales)",
    degrees: seven([0, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14]),
  },
};

// Interval names by semitones above the root (6 is written ♭5: blues and locrian use it).
export const DEGREE_NAMES = ["1", "♭2", "2", "♭3", "3", "4", "♭5", "5", "♭6", "6", "♭7", "7"];

/** Scale degree of `note` relative to `root` (both stored values), ignoring octaves: "1", "♭3", ... */
export const degreeName = (note, root) => DEGREE_NAMES[(((note - root) % 12) + 12) % 12];

/**
 * The scale a set of sensor notes fits, read from sensor 1 as the root: the smallest scale (fewest notes)
 * that contains every note, in SCALES order on ties (so Major before its modes). "custom" if none fits.
 */
export function describeScale(notes) {
  const root = notes[0];
  const steps = new Set(notes.map((n) => (((n - root) % 12) + 12) % 12));
  let best = null;
  for (const [name, scale] of Object.entries(SCALES)) {
    if (name === "Chromatic" || ![...steps].every((s) => scale.includes(s))) continue;
    if (!best || scale.length < SCALES[best].length) best = name;
  }
  return best ?? "custom";
}

/** Semitones above the root of scale degree `d` (degrees past the last continue an octave higher). */
export function degreeSemitones(scale, d) {
  return scale[d % scale.length] + 12 * Math.floor(d / scale.length);
}

/** Whether `layout` can place `scale` (some layouts need a 7-note scale). */
export const layoutFits = (layoutId, scaleName) => LAYOUTS[layoutId].degrees(SCALES[scaleName]) !== null;

/**
 * Stored (raw) note values for sensors 1-12. `rootRaw` is sensor 1's stored value; TERRA sends raw + 12.
 * Throws when the layout doesn't fit the scale or a note leaves the 0-127 range.
 */
export function layoutNotes(rootRaw, scaleName, layoutId) {
  const scale = SCALES[scaleName], layout = LAYOUTS[layoutId];
  if (!scale) throw new Error(`unknown scale ${scaleName}`);
  if (!layout) throw new Error(`unknown layout ${layoutId}`);
  const degrees = layout.degrees(scale);
  if (!degrees) throw new Error(`${layout.name} needs a 7-note scale`);
  const notes = degrees.map((d) => rootRaw + degreeSemitones(scale, d));
  if (notes.some((n) => n < 0 || n > 127)) throw new Error("this key and octave puts notes outside 0..127: choose a lower octave");
  return notes;
}
