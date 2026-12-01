// Offline stand-in for a TERRA (port of terra/demo.py). Answers live-preset SysEx from a synthetic
// record, modelled on the V1.7 dispatcher as read statically. Not a firmware emulator: it proves
// nothing about hardware behavior. Saved slots are not modelled: requests for them are NAKed.

import { engineValue } from "./engines.js";
import { byteToCc } from "./live.js";
import { layoutNotes } from "./scales.js";
import { sentNote } from "./session.js";
import { Command, SmpKind, buildReply, decodePreset, decodeSmp, encodePreset, encodeSmp, parseRequest } from "./terra.js";

const LIVE = 0x7f;

/** A few saved presets for the demo: bank 1 Polyphonic 1-8 and Bass 1-4, bank 3 two more; the rest empty. */
export function demoSlots() {
  const slots = Array(96).fill(null);
  const make = (group, index, root, scale, layout, knobs) => encodePreset({
    notes: layoutNotes(root, scale, layout), pitchShifter: 0, microtune: Array(12).fill(0),
    engine: engineValue(group, index), echo: index % 2 === 1, variation: index, gyroSensitivity: 2, knobs,
  });
  const scales = ["Harmonic minor", "Major", "Dorian", "Natural minor", "Mixolydian", "Phrygian", "Lydian", "Melodic minor"];
  for (let i = 0; i < 8; i++) slots[i] = make(0, i + 1, 45 + i, scales[i], "classic", [60, 90, 120, 80, 100 + i * 10, 40]);
  for (let i = 0; i < 4; i++) slots[8 + i] = make(2, i + 1, 28 + i * 2, scales[(i + 3) % 8], "bass", [30, 70, 50, 110, 60, 20]);
  slots[32] = make(3, 7, 48, "Major pentatonic", "ascending", [90, 60, 140, 70, 120, 50]);
  slots[33] = make(1, 2, 36, "Chromatic", "ascending", [20, 40, 60, 80, 100, 10]);
  return slots;
}
export const FAULTS = ["nak", "timeout", "bad_crc"];

export const SYNTHETIC_PRESET = {
  notes: [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79],
  pitchShifter: 0,
  microtune: [0, 0, -12, 0, 5, 0, 0, 0, 0, 0, 0, 0],
  engine: 5, echo: true, variation: 12, gyroSensitivity: 3,
  knobs: [64, 128, 200, 90, 110, 40],
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class DemoTerra {
  /** Push "nak", "timeout", "bad_crc" or null onto `faults` to shape the next replies. */
  constructor({ record = encodePreset(SYNTHETIC_PRESET), latencyMs = 0, slots = demoSlots() } = {}) {
    this.live = record.slice();
    this.slots = slots; // 96 saved records (null = empty); read-only for the editor
    this.latencyMs = latencyMs;
    this.faults = [];
    this.requests = []; // every message received
    this.slotRequests = 0;
    this.replies = []; // {due, reply}
    this.onChannelMessage = null; // set by the app, like WebMidiTransport
    this.midiOut = true; // TERRA's MIDI output (TUNE + L + H); off: no notes or CCs, as after a power-up
  }

  /** Turn knob `k` (record byte 26 + k) on the "device": changes the live record and sends its CC. */
  turnKnob(k, byte) {
    this.live[26 + k] = byte;
    const cc = { 5: 102, 0: 103, 1: 104, 2: 105, 3: 106, 4: 107 }[k];
    if (this.midiOut) this.onChannelMessage?.(Uint8Array.of(0xb0, cc, byteToCc(byte)));
  }

  /** Press dynamic sensor A-D (0-3) with a pressure of 0-127 (0 = released): sends CC 16-19. */
  pressDynamic(index, value) {
    if (this.midiOut) this.onChannelMessage?.(Uint8Array.of(0xb0, 16 + index, value));
  }

  /** Touch (`on`) or release a sensor: sends its note on/off the way TERRA does. */
  playNote(sensor, on = true) {
    const p = decodePreset(this.live);
    const note = sentNote(p.notes[sensor], p.pitchShifter);
    if (note !== null && this.midiOut) this.onChannelMessage?.(Uint8Array.of(on ? 0x90 : 0x80, note, on ? 127 : 0));
  }

  send(message) {
    this.requests.push(message.slice());
    const request = parseRequest(message);
    const fault = this.faults.length ? this.faults.shift() : null;
    if (fault !== null && !FAULTS.includes(fault)) throw new Error(`unknown fault ${fault}`);
    let [ok, data] = fault === "nak" ? [false, new Uint8Array()] : this.#handle(request);
    if (fault === "timeout") return; // applied (if valid) but the reply is lost
    if (fault === "bad_crc" && data.length) {
      data = data.slice();
      data[data.length - 1] ^= 1;
    }
    this.replies.push({ due: Date.now() + this.latencyMs, reply: buildReply(request.command, request.bank, request.preset, ok, data) });
  }

  #handle(request) {
    const none = new Uint8Array();
    if (request.command === Command.READ_DUMP) { // 96 records (erased = 0xFF) + pitch-shifter area
      const dump = new Uint8Array(4032).fill(0xff);
      this.slots.forEach((r, i) => { if (r) dump.set(r, i * 32); });
      return [true, encodeSmp(SmpKind.FULL_DUMP, dump)];
    }
    if (request.preset !== LIVE) {
      const index = request.bank * 16 + request.preset;
      if (request.command === Command.READ_PRESET && request.bank < 6 && request.preset < 16) {
        const record = this.slots[index] ?? new Uint8Array(32).fill(0xff); // erased
        return [true, encodeSmp(SmpKind.PRESET, record)];
      }
      this.slotRequests += 1; // counted: anything aimed at a saved slot that isn't a read
      if (request.command === Command.WRITE_PRESET && request.bank < 6 && request.preset < 16) {
        try {
          const out = decodeSmp(request.data);
          if (out.kind !== SmpKind.PRESET) return [false, none];
          this.slots[index] = out.payload.slice(); // stored, like the EEPROM write in block 0x0803C2C2
          return [true, none];
        } catch {
          return [false, none];
        }
      }
      return [false, none];
    }
    if (request.command === Command.READ_PRESET) return [true, encodeSmp(SmpKind.PRESET, this.live)];
    const section = { [Command.WRITE_SCALE]: [0, 24], [Command.WRITE_SOUND]: [24, 32] }[request.command];
    if (!section) return [false, none];
    let record;
    try {
      const out = decodeSmp(request.data);
      if (out.kind !== SmpKind.PRESET) return [false, none];
      record = out.payload;
    } catch {
      return [false, none];
    }
    if (record[0] !== 0xff) this.live.set(record.subarray(...section), section[0]); // 0xFF: ACKed, ignored
    return [true, none];
  }

  async receive(timeoutMs) {
    const next = this.replies[0];
    if (!next) {
      await sleep(timeoutMs);
      return null;
    }
    const wait = next.due - Date.now();
    if (wait > timeoutMs) {
      await sleep(timeoutMs);
      return null;
    }
    if (wait > 0) await sleep(wait);
    return this.replies.shift().reply;
  }

  drain() {
    this.replies = [];
  }

  close() {}
}
