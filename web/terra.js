// TERRA V1.7 SysEx, .smp container and preset codecs: a port of terra/*.py.
// web/vectors.json (made by tools/make_vectors.py) pins every byte to the Python version.

export const HEADER = [0xf0, 0x7e, 0x54, 0x45, 0x52]; // F0, non-real-time, "TER"
export const END = 0xf7;
export const ALL = 0x7f; // bank: full dump; preset: live preset (not stored in EEPROM)
export const ACK_OK = 0x00;
export const ACK_FAIL = 0x01;
export const RECORD_SIZE = 32;
export const DUMP_SIZE = 4032;
export const SENSOR_COUNT = 12;
export const KNOB_COUNT = 6;

export const Command = Object.freeze({
  READ_DUMP: 0x00, WRITE_DUMP: 0x01, READ_ALL_PITCH_SHIFTERS: 0x02, WRITE_ALL_PITCH_SHIFTERS: 0x03,
  READ_PITCH_SHIFTER: 0x04, WRITE_PITCH_SHIFTER: 0x05, READ_PRESET: 0x06, WRITE_PRESET: 0x07,
  READ_SOUND: 0x08, WRITE_SOUND: 0x09, READ_SCALE: 0x0a, WRITE_SCALE: 0x0b,
});
export const commandName = (c) => Object.keys(Command).find((k) => Command[k] === c) ?? `0x${c.toString(16)}`;

export const SmpKind = Object.freeze({ PRESET: 2, FULL_DUMP: 3, PITCH_SHIFTER: 4 });
const PAYLOAD_SIZES = { 2: RECORD_SIZE, 3: DUMP_SIZE, 4: RECORD_SIZE };

const bytes = (x) => (x instanceof Uint8Array ? x : Uint8Array.from(x));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};
const u32le = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));

/** Load each little-endian word and emit its 4+7+7+7+7 bits high-first (V1.7 transmit order). */
export function pack7(data) {
  data = bytes(data);
  if (data.length % 4) throw new Error(`data length ${data.length} is not a multiple of 4`);
  const out = new Uint8Array((data.length / 4) * 5);
  for (let i = 0, o = 0; i < data.length; i += 4, o += 5) {
    const w = u32le(data, i);
    out[o] = w >>> 28; out[o + 1] = (w >>> 21) & 0x7f; out[o + 2] = (w >>> 14) & 0x7f;
    out[o + 3] = (w >>> 7) & 0x7f; out[o + 4] = w & 0x7f;
  }
  return out;
}

export function unpack7(data) {
  data = bytes(data);
  if (data.length % 5) throw new Error(`packed length ${data.length} is not a multiple of 5`);
  const out = new Uint8Array((data.length / 5) * 4);
  for (let i = 0, o = 0; i < data.length; i += 5, o += 4) {
    const g = data.subarray(i, i + 5);
    if (g[0] > 0x0f || g.some((b) => b > 0x7f)) throw new Error(`invalid packed group at offset ${i}`);
    const w = ((g[0] << 28) | (g[1] << 21) | (g[2] << 14) | (g[3] << 7) | g[4]) >>> 0;
    out[o] = w & 0xff; out[o + 1] = (w >>> 8) & 0xff; out[o + 2] = (w >>> 16) & 0xff; out[o + 3] = w >>> 24;
  }
  return out;
}

/** STM32 hardware CRC: polynomial 0x04C11DB7, init all ones, little-endian input words. */
export function stm32Crc(data) {
  data = bytes(data);
  if (data.length % 4) throw new Error(`payload length ${data.length} is not a multiple of 4`);
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 4) {
    crc = (crc ^ u32le(data, i)) >>> 0;
    for (let k = 0; k < 32; k++) crc = (crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1) >>> 0;
  }
  return crc;
}

export function encodeSmp(kind, payload) {
  payload = bytes(payload);
  const size = PAYLOAD_SIZES[kind];
  if (size === undefined) throw new Error(`unknown .smp kind ${kind}`);
  if (payload.length !== size) throw new Error(`kind ${kind} payload must be ${size} bytes, got ${payload.length}`);
  const header = new Uint8Array(16);
  header.set([0x53, 0x4f, 0x4d, 0x41, kind, 0, 0, 0, 0x54, 0x45, 0x52, 0x52]); // "SOMA" kind 0 0 0 "TERR"
  new DataView(header.buffer).setUint32(12, stm32Crc(payload), true);
  return concat(header, payload);
}

/** Check header, CRC and payload size; return {kind, payload}. */
export function decodeSmp(blob) {
  blob = bytes(blob);
  if (blob.length < 16) throw new Error("truncated SOMA TERRA header");
  if (ascii(blob, 0, 4) !== "SOMA" || ascii(blob, 8, 4) !== "TERR") throw new Error("not a SOMA TERRA container");
  const payload = blob.slice(16);
  const stored = u32le(blob, 12);
  const computed = stm32Crc(payload);
  if (stored !== computed) {
    throw new Error(`CRC mismatch: stored ${stored.toString(16)}, computed ${computed.toString(16)}`);
  }
  const kind = blob[4];
  const size = PAYLOAD_SIZES[kind];
  if (size === undefined) throw new Error(`not a valid .smp kind: ${kind}`);
  if (payload.length !== size) throw new Error(`kind ${kind} payload must be ${size} bytes, got ${payload.length}`);
  return { kind, payload };
}

/** 32-byte preset record -> fields (terra/preset.py Preset.decode). */
export function decodePreset(record) {
  record = bytes(record);
  if (record.length !== RECORD_SIZE) throw new Error(`record must be ${RECORD_SIZE} bytes, got ${record.length}`);
  const notes = record.subarray(0, 12);
  const mode = record[24], extra = record[25];
  return {
    notes: [...notes].map((b) => b & 0x7f),
    pitchShifter: [...notes].reduce((acc, b, n) => acc | ((b >> 7) << n), 0),
    microtune: [...record.subarray(12, 24)].map((b) => (b > 127 ? b - 256 : b)),
    engine: mode & 0x3f,
    echo: Boolean(mode & 0x40),
    variation: (mode >> 7) | ((extra >> 3) << 1),
    gyroSensitivity: extra & 0x07,
    knobs: [...record.subarray(26, 32)],
  };
}

export function encodePreset(p) {
  const inRange = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  const checks = {
    notes: p.notes.length === SENSOR_COUNT && p.notes.every((n) => inRange(n, 0, 127)),
    pitchShifter: inRange(p.pitchShifter, 0, 0xfff),
    microtune: p.microtune.length === SENSOR_COUNT && p.microtune.every((m) => inRange(m, -128, 127)),
    engine: inRange(p.engine, 0, 63),
    variation: inRange(p.variation, 0, 63),
    gyroSensitivity: inRange(p.gyroSensitivity, 0, 7),
    knobs: p.knobs.length === KNOB_COUNT && p.knobs.every((k) => inRange(k, 0, 255)),
  };
  const bad = Object.keys(checks).filter((k) => !checks[k]);
  if (bad.length) throw new Error(`invalid preset fields: ${bad.join(", ")}`);
  const out = new Uint8Array(RECORD_SIZE);
  p.notes.forEach((n, i) => { out[i] = n | (((p.pitchShifter >> i) & 1) << 7); });
  p.microtune.forEach((m, i) => { out[12 + i] = m & 0xff; });
  out[24] = p.engine | ((p.echo ? 1 : 0) << 6) | ((p.variation & 1) << 7);
  out[25] = p.gyroSensitivity | ((p.variation >> 1) << 3);
  out.set(p.knobs, 26);
  return out;
}

function checkCommand(command) {
  if (!Object.values(Command).includes(command)) throw new Error(`unknown command ${command}`);
}

function checkAddress(bank, preset) {
  if (!((bank >= 0 && bank < 6) || bank === ALL)) throw new Error(`bank ${bank} out of range`);
  if (!((preset >= 0 && preset < 16) || preset === ALL)) throw new Error(`preset ${preset} out of range`);
}

/** Frame a message to TERRA; `data` is the unpacked .smp content. */
export function buildRequest(command, bank, preset, data = new Uint8Array()) {
  checkCommand(command);
  checkAddress(bank, preset);
  return concat(Uint8Array.from(HEADER), Uint8Array.of(command, bank, preset, command), pack7(data), Uint8Array.of(END));
}

export function buildReply(command, bank, preset, ok, data = new Uint8Array()) {
  checkCommand(command);
  return concat(Uint8Array.from(HEADER), Uint8Array.of(command, bank, preset, ok ? ACK_OK : ACK_FAIL),
    pack7(data), Uint8Array.of(END));
}

function splitFrame(message) {
  message = bytes(message);
  if (message.length < HEADER.length + 5 || HEADER.some((b, i) => message[i] !== b)) {
    throw new Error("not a TERRA SysEx message");
  }
  if (message[message.length - 1] !== END) throw new Error("missing F7 at end of message");
  return [message.subarray(5, 9), message.subarray(9, message.length - 1)];
}

export function parseRequest(message) {
  const [[command, bank, preset, repeat], packed] = splitFrame(message);
  if (repeat !== command) throw new Error(`command byte ${command} not repeated (got ${repeat})`);
  checkCommand(command);
  checkAddress(bank, preset);
  return { command, bank, preset, data: unpack7(packed) };
}

export function parseReply(message) {
  const [[command, bank, preset, ack], packed] = splitFrame(message);
  if (ack !== ACK_OK && ack !== ACK_FAIL) throw new Error(`invalid ack byte ${ack}`);
  checkCommand(command);
  return { command, bank, preset, ok: ack === ACK_OK, data: unpack7(packed) };
}

export const toHex = (b) => [...bytes(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (s) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
