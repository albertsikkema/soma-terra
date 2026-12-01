// What TERRA reports on its own MIDI out while you play (V1.7, midi_out_pump 0x08039940, static):
// knob CCs 102-107 = trunc(0.1 + knob * 127) from the smoothed knobs (0x2001C2EC), sent only when the
// value changes; note on/off per sensor with note = stored + 12 (+ pitch-shifter offset). Pure module.

import { sentNote } from "./session.js";

// CC number -> editor knob index (record byte 26 + index): CC102 is knobs[5], CC103-107 are knobs[0..4].
export const KNOB_CC = { 102: 5, 103: 0, 104: 1, 105: 2, 106: 3, 107: 4 };

// CC 16-19 = trunc(v * 127) of four floats at 0x2001C350 that every synthesis engine reads, sent on change:
// the four dynamic sensors A-D (static reading). The order A..D = CC 16..19 is an assumption to confirm.
export const DYNAMIC_CC = { 16: 0, 17: 1, 18: 2, 19: 3 };

// TERRA's MIDI output is off after every power-up (manual p. 21); it is switched on only with TUNE + L + H on TERRA.
// With it on, a turned knob sends its CC at once; a knob change seen only by the 1.5 s re-read means it is off.
export const MIDI_QUIET_MS = 3000;

/** True when a re-read shows a turned knob but TERRA sent no MIDI for `MIDI_QUIET_MS`: its MIDI output is off. */
export function midiOutLooksOff(knobsBefore, knobsNow, lastChannelAt, now) {
  return knobsNow.some((v, k) => v !== knobsBefore[k]) && now - lastChannelAt > MIDI_QUIET_MS;
}

/** Status byte + data -> { type, channel, a, b } for note on/off and control change; null otherwise. */
export function parseChannelMessage(data) {
  if (data.length < 3) return null;
  const kind = data[0] & 0xf0, channel = data[0] & 0x0f, a = data[1], b = data[2];
  if (kind === 0xb0) return { type: "cc", channel, a, b };
  if (kind === 0x90) return { type: b > 0 ? "noteon" : "noteoff", channel, a, b };
  if (kind === 0x80) return { type: "noteoff", channel, a, b };
  return null;
}

/** Best guess of the preset byte (0-255) behind a knob CC; a read gives the exact value. */
export function ccToByte(cc) {
  // cc = trunc(0.1 + f * 127) means f lies in [(cc - 0.1) / 127, (cc + 0.9) / 127); take the middle.
  return Math.min(255, Math.max(0, Math.floor(((cc + 0.4) / 127) * 255)));
}

/** Inverse used by the demo device: the CC TERRA would send for a preset byte. */
export const byteToCc = (byte) => Math.trunc(0.1 + (byte / 255) * 127);

/**
 * Track held notes (`held`: Map "channel:note" -> count) by note, not by sensor, so a note-off clears its
 * note even after the scale changed in between. TERRA recomputes a note-off from the current tuning
 * (midi_out_pump), so after a retune the note-off number can differ from the note-on: if that exact note
 * isn't held but its channel holds exactly one note (TERRA plays each voice on its own channel), that note
 * is released. CC 120/123 (all sound/notes off) clears everything. Returns whether `msg` was handled.
 */
export function updateHeld(held, msg) {
  if (msg.type === "noteon") {
    const key = `${msg.channel}:${msg.a}`;
    held.set(key, (held.get(key) ?? 0) + 1);
  } else if (msg.type === "noteoff") {
    let key = `${msg.channel}:${msg.a}`;
    if (!held.has(key)) {
      const onChannel = [...held.keys()].filter((k) => k.startsWith(`${msg.channel}:`));
      if (onChannel.length !== 1) return true; // unknown note-off: nothing to release
      key = onChannel[0];
    }
    const count = held.get(key);
    if (count > 1) held.set(key, count - 1);
    else held.delete(key);
  } else if (msg.type === "cc" && (msg.a === 120 || msg.a === 123)) {
    held.clear();
  } else {
    return false;
  }
  return true;
}

/** Sensors (0-11) whose sent note is held right now; none where the mapping isn't known. */
export function playedSensors(held, preset) {
  const notes = new Set([...held.keys()].map((k) => Number(k.split(":")[1])));
  return new Set(preset.notes.flatMap((stored, i) => (notes.has(sentNote(stored, preset.pitchShifter)) ? [i] : [])));
}
