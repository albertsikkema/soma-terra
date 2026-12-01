// Live-preset session for TERRA V1.7: a port of terra/editor.py. No DOM, no Web MIDI.
//
// Every write goes to the live preset (preset byte 0x7F). In the V1.7 dispatcher a bank < 6 with
// preset < 16 writes EEPROM instead (blocks 0x0803C348 / 0x0803C3C4), so writeRequest refuses
// anything else. An ACK only means TERRA accepted the request.

import {
  Command, SmpKind, buildRequest, commandName, decodePreset, decodeSmp, encodePreset, encodeSmp,
  parseReply,
} from "./terra.js";

export const LIVE = 0x7f;
export const DEFAULT_TIMEOUT_MS = 2000;
const SECTIONS = { scale: [0, 24], sound: [24, 32] }; // record bytes each write changes on TERRA
export const KNOB_NAMES = ["Note Release", "Sea", "Sun", "FX Time", "FX Mix", "Param. Release"]; // bytes 26-31
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export class TerraError extends Error {
  constructor(message) { super(message); this.name = new.target.name; }
}
export class Nak extends TerraError {}
export class ReplyTimeout extends TerraError {}
export class BadReply extends TerraError {}

// Checked on one TERRA (2026-12-01), pitch-shifter index 0: stored 60 is sent as note 72.
export const SENT_NOTE_OFFSET = 12;

/**
 * MIDI note TERRA sends for a stored value while no pitch-shift sensor is held, or null above 127.
 * midi_out_pump adds the pitch-shifter table entry of the held combination; with nothing held that is the
 * "nothing-pressed" state, which the manual (p. 19-20, 59) says is tuned to zero in all factory pitch-shifter
 * presets, whatever the preset's pitch-shifter index. Notes played while holding a pitch-shift sensor differ.
 */
export function sentNote(stored, _pitchShifter) {
  const note = stored + SENT_NOTE_OFFSET;
  return note <= 127 ? note : null;
}

/** "72 C4": sent note and name, middle C (60) = C3 as in Ableton; "?" if unknown. */
export function noteLabel(stored, pitchShifter) {
  const note = sentNote(stored, pitchShifter);
  return note === null ? "?" : `${note} ${NOTE_NAMES[note % 12]}${Math.floor(note / 12) - 2}`;
}

export const readRequest = () => buildRequest(Command.READ_PRESET, LIVE, LIVE);

export const BANKS = 6;
export const SLOTS = 16; // presets per bank

/** Read Preset for a saved slot: bank 0-5, slot 0-15. Reading only; the editor never writes a slot. */
export function readSlotRequest(bank, slot) {
  if (!(Number.isInteger(bank) && bank >= 0 && bank < BANKS && Number.isInteger(slot) && slot >= 0 && slot < SLOTS)) {
    throw new Error(`no such preset slot: bank ${bank}, slot ${slot}`);
  }
  return buildRequest(Command.READ_PRESET, bank, slot);
}

/**
 * Write Preset to a saved slot: stores the 32-byte record in EEPROM (dispatcher block 0x0803C2C2 checks the
 * type-2 header and CRC, then writes exactly that slot). The only request that changes TERRA's memory; the
 * live preset is untouched. Kept apart from writeRequest, which can only address the live preset.
 */
export function saveRequest(bank, slot, record) {
  readSlotRequest(bank, slot); // same range checks: 6 banks x 16 slots, never the live preset
  encodePreset(decodePreset(record)); // validates length and fields
  if (record[0] === 0xff) throw new Error("record byte 0 is 0xFF: TERRA would treat the slot as empty");
  return buildRequest(Command.WRITE_PRESET, bank, slot, encodeSmp(SmpKind.PRESET, record));
}

export const ERASED_RECORD = new Uint8Array(32).fill(0xff);

/** Write Preset with an erased record (all 0xFF): TERRA then treats the slot as empty. */
export function eraseRequest(bank, slot) {
  readSlotRequest(bank, slot); // same range checks as reading and saving
  return buildRequest(Command.WRITE_PRESET, bank, slot, encodeSmp(SmpKind.PRESET, ERASED_RECORD));
}

/** Read Dump: the whole preset memory (96 slots + pitch-shifter tables) as a 4048-byte .smp; read only. */
export const readDumpRequest = () => buildRequest(Command.READ_DUMP, LIVE, LIVE);
export const DUMP_TIMEOUT_MS = 10000; // ~5 kB of SysEx at 31250 baud is about 1.6 s

/** preset_apply treats record byte 0 == 0xFF as an empty slot (erased EEPROM). */
export const isEmptyRecord = (record) => record[0] === 0xff;

export function writeRequest(command, record) {
  if (command !== Command.WRITE_SCALE && command !== Command.WRITE_SOUND) {
    throw new Error(`editor only sends Write Scale or Write Sound, not ${commandName(command)}`);
  }
  encodePreset(decodePreset(record)); // validates length and fields
  if (record[0] === 0xff) {
    // preset_apply treats byte 0 == 0xFF as an empty slot: it ignores the record but TERRA still ACKs.
    throw new Error("sensor 1 note 127 with pitch-shifter bit 0 encodes as 0xFF, which TERRA ignores");
  }
  return buildRequest(command, LIVE, LIVE, encodeSmp(SmpKind.PRESET, record));
}

/** `base` with only note values and fine offsets replaced; pitch-shifter bits stay. */
export const withScale = (base, notes, microtune) =>
  encodePreset({ ...decodePreset(base), notes: [...notes], microtune: [...microtune] });

/**
 * `base` with only the six knob bytes replaced, and the engine (byte 24 bits 0-5) when given. Echo, variation
 * and gyro stay as they are. Write Sound applies engine, echo, gyro and knobs live (preset_apply mode 1).
 */
export function withSound(base, knobs, engine) {
  const preset = { ...decodePreset(base), knobs: [...knobs] };
  if (engine !== undefined) preset.engine = engine;
  return encodePreset(preset);
}

/** Parse a reply; fail unless it is an ACK for `command` at `bank`/`preset` (default: the live preset). */
export function checkReply(message, command, bank = LIVE, preset = LIVE) {
  let reply;
  try {
    reply = parseReply(message);
  } catch (e) {
    throw new BadReply(`malformed reply: ${e.message}`);
  }
  if (reply.command !== command || reply.bank !== bank || reply.preset !== preset) {
    throw new BadReply(`unexpected reply ${commandName(reply.command)} ${reply.bank}/${reply.preset}`);
  }
  if (!reply.ok) throw new Nak(`TERRA rejected ${commandName(command)} (NAK)`);
  return reply;
}

export function recordFromReply(data) {
  let out;
  try {
    out = decodeSmp(data);
  } catch (e) {
    throw new BadReply(`invalid preset container: ${e.message}`);
  }
  if (out.kind !== SmpKind.PRESET) throw new BadReply(`expected a preset container, got kind ${out.kind}`);
  return out.payload;
}

/**
 * Original snapshot, last known device state and requests, one at a time.
 * `original`: first successful read. `device`: last read or ACKed record. A section in `unknown`
 * timed out or got a bad reply, so TERRA may or may not have applied it. Unsent edits live in the UI.
 * Transport: send(bytes), receive(timeoutMs) -> Promise<bytes|null>, drain(), close().
 */
export class Session {
  constructor(transport, timeoutMs = DEFAULT_TIMEOUT_MS) {
    this.transport = transport;
    this.timeoutMs = timeoutMs;
    this.original = null;
    this.device = null;
    this.unknown = new Set();
    this.busy = false;
  }

  async #request(message, command, bank = LIVE, preset = LIVE, timeoutMs = this.timeoutMs) {
    this.transport.drain();
    this.transport.send(message);
    const deadline = Date.now() + timeoutMs;
    for (let left = timeoutMs; left > 0; left = deadline - Date.now()) {
      const reply = await this.transport.receive(left);
      if (reply === null) break;
      const ours = reply.length > 8 && reply[5] === command && reply[6] === bank && reply[7] === preset;
      if (ours && message.slice(0, 5).every((b, i) => reply[i] === b)) return checkReply(reply, command, bank, preset);
    }
    throw new ReplyTimeout(`no reply to ${commandName(command)} within ${timeoutMs / 1000} s`);
  }

  async #exclusive(fn) {
    if (this.busy) throw new Error("another request is still running");
    this.busy = true;
    try {
      return await fn();
    } finally {
      this.busy = false;
    }
  }

  read() {
    return this.#exclusive(async () => {
      const reply = await this.#request(readRequest(), Command.READ_PRESET);
      const record = recordFromReply(reply.data);
      this.original ??= record.slice();
      this.device = record.slice();
      this.unknown.clear();
      return record;
    });
  }

  /**
   * Read the 96 saved slots, calling onSlot(bank, slot, record | null) for each (null = empty).
   * Read-only: Read Preset with a slot address returns the EEPROM record and changes nothing.
   */
  readSlots(onSlot) {
    return this.#exclusive(async () => {
      for (let bank = 0; bank < BANKS; bank++) {
        for (let slot = 0; slot < SLOTS; slot++) {
          const reply = await this.#request(readSlotRequest(bank, slot), Command.READ_PRESET, bank, slot);
          const record = recordFromReply(reply.data);
          onSlot(bank, slot, isEmptyRecord(record) ? null : record);
        }
      }
    });
  }

  /** The whole preset memory as a .smp file (header + 4032-byte dump, CRC checked). Read only. */
  readDump(timeoutMs = DUMP_TIMEOUT_MS) {
    return this.#exclusive(async () => {
      const reply = await this.#request(readDumpRequest(), Command.READ_DUMP, LIVE, LIVE, timeoutMs);
      let kind;
      try {
        ({ kind } = decodeSmp(reply.data));
      } catch (e) {
        throw new BadReply(`invalid dump: ${e.message}`);
      }
      if (kind !== SmpKind.FULL_DUMP) throw new BadReply(`expected a full dump, got kind ${kind}`);
      return reply.data;
    });
  }

  /**
   * Store `record` in a saved slot, then read the slot back and require the same 32 bytes. Only then is it
   * saved; a NAK, a missing reply or a different read-back fails.
   */
  saveToSlot(bank, slot, record) {
    return this.#exclusive(async () => {
      await this.#request(saveRequest(bank, slot, record), Command.WRITE_PRESET, bank, slot);
      const reply = await this.#request(readSlotRequest(bank, slot), Command.READ_PRESET, bank, slot);
      const back = recordFromReply(reply.data);
      if (!back.every((b, i) => b === record[i])) throw new BadReply(`read-back of bank ${bank + 1} slot ${slot + 1} differs from what was saved`);
      return back;
    });
  }

  /** Empty a saved slot: write an erased record, then read it back and require it to be erased. */
  eraseSlot(bank, slot) {
    return this.#exclusive(async () => {
      await this.#request(eraseRequest(bank, slot), Command.WRITE_PRESET, bank, slot);
      const reply = await this.#request(readSlotRequest(bank, slot), Command.READ_PRESET, bank, slot);
      const back = recordFromReply(reply.data);
      if (!back.every((b) => b === 0xff)) throw new BadReply(`read-back of bank ${bank + 1} slot ${slot + 1} is not empty`);
    });
  }

  async #write(part, command, record) {
    const message = writeRequest(command, record);
    try {
      await this.#request(message, command);
    } catch (e) {
      if (e instanceof ReplyTimeout || e instanceof BadReply) this.unknown.add(part); // TERRA may have applied it
      throw e;
    }
    const [start, end] = SECTIONS[part];
    const device = this.device.slice();
    device.set(record.subarray(start, end), start);
    this.device = device;
    this.unknown.delete(part);
  }

  #requireRead() {
    if (this.device === null) throw new Error("read the live preset first");
    return this.device;
  }

  applyScale(notes, microtune) {
    return this.#exclusive(() => this.#write("scale", Command.WRITE_SCALE, withScale(this.#requireRead(), notes, microtune)));
  }

  applySound(knobs, engine) {
    return this.#exclusive(() => this.#write("sound", Command.WRITE_SOUND, withSound(this.#requireRead(), knobs, engine)));
  }

  /** Send the original scale bytes, then the original sound bytes; report each part separately. */
  /** Send the original scale bytes, then the original sound bytes; report each part separately. */
  restore() {
    return this.#exclusive(() => this.#applyRecord(this.original));
  }

  /**
   * Load a record (e.g. a saved preset) into the live preset: its scale bytes, then its sound bytes, each
   * part reported separately. Live writes only, so the saved slot is never touched. TERRA's preset_apply
   * doesn't set the variation, so the live variation stays as it is.
   */
  loadRecord(record) {
    return this.#exclusive(() => this.#applyRecord(record));
  }

  async #applyRecord(source) {
    this.#requireRead();
    const results = [];
    for (const [part, command] of [["scale", Command.WRITE_SCALE], ["sound", Command.WRITE_SOUND]]) {
      const [start, end] = SECTIONS[part];
      const record = this.device.slice();
      record.set(source.subarray(start, end), start);
      try {
        await this.#write(part, command, record);
        results.push({ part, ok: true, error: null });
      } catch (error) {
        results.push({ part, ok: false, error });
      }
    }
    return results;
  }
}
