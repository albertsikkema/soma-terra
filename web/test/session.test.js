// Port of tests/test_editor.py, against the JS demo device.
import assert from "node:assert/strict";
import { test } from "node:test";

import { DemoTerra, SYNTHETIC_PRESET } from "../demo.js";
import {
  BadReply, LIVE, Nak, ReplyTimeout, Session, checkReply, eraseRequest, noteLabel, readSlotRequest, saveRequest, sentNote,
  withScale, withSound, writeRequest,
} from "../session.js";
import { Command, SmpKind, buildReply, decodePreset, decodeSmp, encodePreset, parseRequest } from "../terra.js";

const FAST = 50; // ms timeout for fault tests
const SYNTH = encodePreset(SYNTHETIC_PRESET);

function session(options) {
  const device = new DemoTerra(options);
  return [new Session(device, FAST), device];
}

function rng(seed) { // small deterministic PRNG (mulberry32)
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randInt = (r, lo, hi) => lo + Math.floor(r() * (hi - lo));
const randomRecord = (r) => {
  const rec = Uint8Array.from({ length: 32 }, () => randInt(r, 0, 256));
  rec[0] &= 0x7f; // byte 0 != 0xFF
  return rec;
};
const sentRecords = (device) => device.requests.map(parseRequest).filter((q) => q.data.length)
  .map((q) => [q.command, decodeSmp(q.data).payload]);
const eq = (a, b) => assert.deepEqual([...a], [...b]);

test("withScale changes only note values and fine offsets", () => {
  for (let seed = 0; seed < 20; seed++) {
    const r = rng(seed), base = randomRecord(r);
    const notes = Array.from({ length: 12 }, () => randInt(r, 0, 128));
    const fine = Array.from({ length: 12 }, () => randInt(r, -128, 128));
    const out = withScale(base, notes, fine);
    eq(out.subarray(24), base.subarray(24));
    eq([...out.subarray(0, 12)].map((b) => b & 0x80), [...base.subarray(0, 12)].map((b) => b & 0x80));
    assert.deepEqual(decodePreset(out).notes, notes);
    assert.deepEqual(decodePreset(out).microtune, fine);
  }
});

test("withSound changes only the knob bytes", () => {
  for (let seed = 0; seed < 20; seed++) {
    const r = rng(seed), base = randomRecord(r);
    const knobs = Array.from({ length: 6 }, () => randInt(r, 0, 256));
    const out = withSound(base, knobs);
    eq(out.subarray(0, 26), base.subarray(0, 26));
    eq(out.subarray(26), knobs);
  }
});

test("unchanged edits reproduce the record exactly", () => {
  const p = decodePreset(SYNTH);
  eq(withScale(SYNTH, p.notes, p.microtune), SYNTH);
  eq(withSound(SYNTH, p.knobs), SYNTH);
});

test("writeRequest targets the live preset with a valid container", () => {
  for (const command of [Command.WRITE_SCALE, Command.WRITE_SOUND]) {
    const req = parseRequest(writeRequest(command, SYNTH));
    assert.deepEqual([req.command, req.bank, req.preset], [command, LIVE, LIVE]);
    const out = decodeSmp(req.data);
    assert.equal(out.kind, SmpKind.PRESET);
    eq(out.payload, SYNTH);
  }
});

test("writeRequest refuses other commands and records TERRA would ignore", () => {
  for (const c of [Command.WRITE_PRESET, Command.WRITE_DUMP, Command.READ_PRESET]) assert.throws(() => writeRequest(c, SYNTH));
  const ignored = SYNTH.slice();
  ignored[0] = 0xff;
  assert.throws(() => writeRequest(Command.WRITE_SCALE, ignored), /0xFF/);
});

test("every request targets the live preset", async () => {
  const [s, device] = session();
  await s.read();
  await s.applyScale(Array(12).fill(61), Array(12).fill(3));
  await s.applySound([1, 2, 3, 4, 5, 6]);
  await s.restore();
  await s.read();
  assert.equal(device.requests.length, 6);
  for (const m of device.requests) {
    const q = parseRequest(m);
    assert.deepEqual([q.bank, q.preset], [LIVE, LIVE]);
  }
  assert.equal(device.slotRequests, 0);
});

test("the first read is kept as the original", async () => {
  const [s] = session();
  const first = await s.read();
  await s.applySound(Array(6).fill(9));
  const second = await s.read();
  eq(s.original, SYNTH);
  eq(first, SYNTH);
  eq(s.device, second);
  assert.notDeepEqual([...second], [...first]);
});

test("nothing is sent before a read", async () => {
  const [s, device] = session();
  await assert.rejects(s.applySound(Array(6).fill(0)), /read the live preset first/);
  await assert.rejects(s.restore(), /read the live preset first/);
  assert.equal(device.requests.length, 0);
});

test("one request at a time", async () => {
  const [s, device] = session({ latencyMs: 20 });
  const first = s.read();
  await assert.rejects(s.read(), /still running/);
  await first;
  assert.equal(device.requests.length, 1);
  assert.equal(s.busy, false);
});

test("Apply Sound carries the device scale, not unsent scale edits", async () => {
  const [s, device] = session();
  await s.read();
  await s.applySound([10, 20, 30, 40, 50, 60]);
  const [[command, record]] = sentRecords(device);
  assert.equal(command, Command.WRITE_SOUND);
  eq(record.subarray(0, 26), SYNTH.subarray(0, 26));
  eq(record.subarray(26), [10, 20, 30, 40, 50, 60]);
});

test("scale and sound writes update the device state per section", async () => {
  const [s, device] = session();
  await s.read();
  const notes = SYNTHETIC_PRESET.notes.map((n) => n + 1);
  await s.applyScale(notes, SYNTHETIC_PRESET.microtune);
  await s.applySound(Array(6).fill(1));
  assert.deepEqual(decodePreset(s.device).notes, notes);
  assert.deepEqual(decodePreset(s.device).knobs, Array(6).fill(1));
  eq(s.device, device.live);
});

test("a read with a bad CRC is not kept", async () => {
  const [s, device] = session();
  device.faults.push("bad_crc");
  await assert.rejects(s.read(), (e) => e instanceof BadReply && /CRC/.test(e.message));
  assert.equal(s.original, null);
  assert.equal(s.device, null);
});

for (const part of ["scale", "sound"]) {
  const apply = (s) => (part === "scale" ? s.applyScale(Array(12).fill(70), Array(12).fill(0)) : s.applySound(Array(6).fill(0)));

  test(`NAK on ${part} fails and leaves the device state`, async () => {
    const [s, device] = session();
    const before = await s.read();
    device.faults.push("nak");
    await assert.rejects(apply(s), Nak);
    eq(s.device, before);
    assert.equal(s.unknown.size, 0);
  });

  test(`timeout on ${part} fails and marks it unknown until the next read`, async () => {
    const [s, device] = session();
    const before = await s.read();
    device.faults.push("timeout");
    await assert.rejects(apply(s), ReplyTimeout);
    eq(s.device, before);
    assert.deepEqual([...s.unknown], [part]);
    await s.read();
    assert.equal(s.unknown.size, 0);
  });
}

test("read timeout and NAK fail", async () => {
  const [s, device] = session();
  device.faults.push("timeout", "nak");
  await assert.rejects(s.read(), ReplyTimeout);
  await assert.rejects(s.read(), Nak);
  assert.equal(s.original, null);
});

test("restore returns the live preset to the original", async () => {
  const [s, device] = session();
  const original = await s.read();
  await s.applyScale(Array(12).fill(50), Array(12).fill(-5));
  await s.applySound(Array(6).fill(0));
  const results = await s.restore();
  assert.deepEqual(results.map((r) => [r.part, r.ok]), [["scale", true], ["sound", true]]);
  eq(device.live, original);
  eq(s.device, original);
});

test("restore reports a partial failure per part", async () => {
  const [s, device] = session();
  const original = await s.read();
  await s.applyScale(Array(12).fill(50), Array(12).fill(0));
  await s.applySound(Array(6).fill(0));
  device.faults.push(null, "timeout");
  const [scale, sound] = await s.restore();
  assert.ok(scale.ok && scale.part === "scale");
  assert.ok(!sound.ok && sound.error instanceof ReplyTimeout);
  // The demo applied the write but dropped the reply, so the editor can't know: it says unknown.
  eq(device.live, original);
  assert.deepEqual([...s.unknown], ["sound"]);
  assert.notDeepEqual([...s.device.subarray(24)], [...original.subarray(24)]);
});

test("restore sends the original pitch-shifter bits", async () => {
  const record = SYNTH.slice();
  record[0] |= 0x80; // pitch-shifter bit 0
  const [s, device] = session({ record });
  await s.read();
  await s.applyScale(Array(12).fill(40), Array(12).fill(0));
  await s.restore();
  eq(device.live, record);
});

test("saved slots are read, never written; empty slots read as null", async () => {
  const [s, device] = session();
  await s.read();
  const seen = [];
  await s.readSlots((bank, slot, record) => seen.push([bank, slot, record]));
  assert.equal(seen.length, 96);
  assert.deepEqual(seen.slice(0, 3).map(([b, sl]) => [b, sl]), [[0, 0], [0, 1], [0, 2]]);
  eq(seen[0][2], device.slots[0]);
  assert.equal(seen.filter(([, , r]) => r === null).length, device.slots.filter((r) => r === null).length);
  const requests = device.requests.slice(1).map(parseRequest);
  assert.ok(requests.every((q) => q.command === Command.READ_PRESET && q.bank < 6 && q.preset < 16));
  assert.equal(device.slotRequests, 0); // nothing but reads reached a saved slot
});

test("readSlotRequest refuses addresses outside the 96 slots", () => {
  for (const [b, sl] of [[6, 0], [-1, 0], [0, 16], [0, 0x7f], [1.5, 0]]) assert.throws(() => readSlotRequest(b, sl));
  const q = parseRequest(readSlotRequest(5, 15));
  assert.deepEqual([q.command, q.bank, q.preset], [Command.READ_PRESET, 5, 15]);
});

test("a slot reply for another address is not taken", async () => {
  const [s, device] = session();
  await s.read();
  const real = device.send.bind(device);
  device.send = (m) => { // answer slot reads with a reply for slot 0/9 instead
    const q = parseRequest(m);
    if (q.preset !== LIVE) {
      device.requests.push(m.slice());
      device.replies.push({ due: Date.now(), reply: buildReply(Command.READ_PRESET, 0, 9, true, new Uint8Array()) });
    } else real(m);
  };
  await assert.rejects(s.readSlots(() => {}), ReplyTimeout);
});

test("loadRecord puts a saved preset into the live preset with live writes only", async () => {
  const [s, device] = session();
  await s.read();
  const preset = device.slots[2];
  const results = await s.loadRecord(preset);
  assert.deepEqual(results.map((r) => r.ok), [true, true]);
  eq(device.live, preset);
  eq(s.device, preset);
  eq(s.original, SYNTH); // the session original stays the first read
  assert.equal(device.slotRequests, 0);
  for (const m of device.requests.slice(1)) assert.equal(parseRequest(m).preset, LIVE);
});

test("saveRequest only addresses the 96 slots, never the live preset", () => {
  for (const [b, sl] of [[6, 0], [0, 16], [0x7f, 0x7f], [0, 0x7f], [-1, 0]]) assert.throws(() => saveRequest(b, sl, SYNTH));
  const q = parseRequest(saveRequest(2, 0, SYNTH));
  assert.deepEqual([q.command, q.bank, q.preset], [Command.WRITE_PRESET, 2, 0]);
  const out = decodeSmp(q.data);
  assert.equal(out.kind, SmpKind.PRESET);
  eq(out.payload, SYNTH);
  const empty = SYNTH.slice();
  empty[0] = 0xff;
  assert.throws(() => saveRequest(2, 0, empty), /0xFF/);
});

test("saveToSlot stores the record, reads it back and leaves the live preset alone", async () => {
  const [s, device] = session();
  await s.read();
  const record = device.slots[0].slice();
  await s.saveToSlot(2, 5, record);
  eq(device.slots[2 * 16 + 5], record);
  eq(device.live, SYNTH);
  const kinds = device.requests.slice(1).map(parseRequest).map((q) => [q.command, q.bank, q.preset]);
  assert.deepEqual(kinds, [[Command.WRITE_PRESET, 2, 5], [Command.READ_PRESET, 2, 5]]);
});

test("a save fails on NAK, on no reply and on a different read-back", async () => {
  const [s, device] = session();
  await s.read();
  device.faults.push("nak");
  await assert.rejects(s.saveToSlot(2, 0, SYNTH), Nak);
  device.faults.push("timeout");
  await assert.rejects(s.saveToSlot(2, 0, SYNTH), ReplyTimeout);
  const store = device.send.bind(device);
  device.send = (m) => { // the write "succeeds" but stores something else
    store(m);
    const q = parseRequest(m);
    if (q.command === Command.WRITE_PRESET) device.slots[q.bank * 16 + q.preset] = device.slots[1];
  };
  await assert.rejects(s.saveToSlot(2, 0, SYNTH), /read-back/);
});

test("eraseSlot empties a slot and checks the read-back", async () => {
  const [s, device] = session();
  await s.read();
  await s.eraseSlot(0, 2);
  assert.ok(device.slots[2].every((b) => b === 0xff));
  const q = parseRequest(device.requests.at(-2));
  assert.deepEqual([q.command, q.bank, q.preset], [Command.WRITE_PRESET, 0, 2]);
  assert.ok(decodeSmp(q.data).payload.every((b) => b === 0xff));
  const found = [];
  await s.readSlots((bank, slot, record) => { if (bank === 0 && slot === 2) found.push(record); });
  assert.deepEqual(found, [null]); // reads as empty
  eq(device.live, SYNTH); // the live preset is untouched
  for (const [b, sl] of [[6, 0], [0x7f, 0x7f]]) assert.throws(() => eraseRequest(b, sl));
  device.faults.push("nak");
  await assert.rejects(s.eraseSlot(0, 3), Nak);
});

test("readDump returns the whole preset memory as a checked .smp", async () => {
  const [s, device] = session();
  await s.read();
  const smp = await s.readDump();
  const { kind, payload } = decodeSmp(smp);
  assert.equal(kind, SmpKind.FULL_DUMP);
  assert.equal(payload.length, 4032);
  eq(payload.subarray(0, 32), device.slots[0]);
  assert.ok(payload.subarray(32 * 95, 32 * 96).every((b) => b === 0xff)); // empty slot 96
  const q = parseRequest(device.requests.at(-1));
  assert.deepEqual([q.command, q.bank, q.preset], [Command.READ_DUMP, LIVE, LIVE]);
  device.faults.push("bad_crc");
  await assert.rejects(s.readDump(), BadReply);
});

test("checkReply rejects mismatched or malformed replies", () => {
  for (const reply of [
    buildReply(Command.WRITE_SOUND, 0, LIVE, true), // wrong bank echo
    buildReply(Command.WRITE_SCALE, LIVE, LIVE, true), // wrong command
    Uint8Array.of(0xf0, 0x7e, 0x54, 0x45, 0x52, 0x09, 0x7f, 0x7f, 0x02, 0xf7), // invalid ack byte
  ]) assert.throws(() => checkReply(reply, Command.WRITE_SOUND), BadReply);
});

test("sent note matches the hardware observation", () => {
  // One TERRA, pitch-shifter 0: raw 60 was sent as note 72, which Ableton names C4.
  assert.equal(sentNote(60, 0), 72);
  assert.equal(noteLabel(60, 0), "72 C4");
  assert.equal(noteLabel(34, 0), "46 A#1");
  const stored = [34, 36, 41, 46, 45, 47, 48, 52, 55, 57, 59, 60];
  const logged = ["A#1", "C2", "F2", "A#2", "A2", "B2", "C3", "E3", "G3", "A3", "B3", "C4"];
  assert.deepEqual(stored.map((n) => noteLabel(n, 0).split(" ")[1]), logged);
});

test("sent note ignores the pitch-shifter index (nothing-pressed state is zero) and stops at 127", () => {
  assert.equal(sentNote(60, 4), 72); // factory presets with a pitch-shifter table, e.g. 2 · 1 with table 4
  assert.equal(noteLabel(60, 4), "72 C4");
  assert.equal(sentNote(116, 0), null);
  assert.equal(noteLabel(116, 0), "?");
});
