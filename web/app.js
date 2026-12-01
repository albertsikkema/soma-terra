// Page wiring: the only module that touches the DOM. Edits made here are sent as they happen (see "sending
// edits"); knobs turned on TERRA are never sent back; one request at a time (Session enforces it too).

import { renderBoard, triangleGlyph } from "./board.js";
import { DemoTerra } from "./demo.js";
import { descriptionKey, exportDescriptions, importDescriptions } from "./descriptions.js";
import { ENGINES, GROUPS, LOW_RATE, decodeEngine, engineLeds, engineName } from "./engines.js";
import { DYNAMIC_CC, KNOB_CC, ccToByte, midiOutLooksOff, parseChannelMessage, playedSensors, updateHeld } from "./live.js";
import { WebMidiTransport, portList, requestMidi } from "./midi.js";
import { LAYOUTS, SCALES, degreeName, describeScale, layoutFits, layoutNotes } from "./scales.js";
import { KNOB_NAMES, ReplyTimeout, SENT_NOTE_OFFSET, Session, TerraError, noteLabel } from "./session.js";
import { decodePreset } from "./terra.js";

const DEMO_LATENCY_MS = 40; // about a real TERRA's reply time; 96 preset reads take a few seconds
const DEMO_LABEL = "Demo (synthetic preset)";
const ACK_NOTE = "TERRA accepted the request; the sound itself is not independently confirmed";
const PX_PER_STEP = 1.5; // knob drag sensitivity
const SYNC_AFTER_MS = 400; // read back after a knob on TERRA has been still this long
const POLL_MS = 1500; // "Follow TERRA": re-read the live preset this often while idle
// FX select LED vs the FX flag (record byte 24 bit 6). Assumed: lit when the flag is 1. Flip if TERRA shows
// the opposite.
const fxLedLit = (preset) => preset.echo;
const STORE_KEY = "terra-editor.connection"; // last used connection: { kind, inId, outId, inName, outName }
const SCALE_STORE_KEY = "terra-editor.scale"; // last chosen { scale, layout } in the Scale menu
const DISCLAIMER_KEY = "terra-editor.disclaimer-accepted";
const KEYS = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const $ = (id) => document.getElementById(id);

const state = {
  conn: { kind: "demo", label: DEMO_LABEL }, // or { kind: "midi", inId, outId, label }
  access: null,
  session: null,
  sessionKey: null,
  edits: null, // { notes[12], fine[12], knobs[6] }: numbers, NaN while a field holds no whole number
  selected: null, // { kind: "note" | "knob", index }
  busy: false,
  held: new Map(), // note numbers TERRA reports as held (note on without note off) -> count
  lastChannelAt: 0, // when TERRA last sent a note or CC (its MIDI output is on)
  dynamic: [0, 0, 0, 0], // A-D pressure as last reported (CC 16-19)
  turned: new Set(), // knobs turned on TERRA since the last read-back
  syncTimer: 0,
  follow: true, // poll the live preset to see changes made on TERRA (no MIDI for those)
  polling: null, // Promise of the poll in flight
  pollTimer: 0,
  changedAt: 0, // when engine/variation/FX/gyro last changed on TERRA (for the flash)
  answering: false, // last request got a reply (NAK counts): drives the power LED with a MIDI session
};

const pretty = (label) => label.replaceAll("#", "♯");
const valid = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const fmtFine = (v) => (v > 0 ? `+${v}` : `${v}`);
const device = () => (state.session?.device ? decodePreset(state.session.device) : null);
const original = () => (state.session?.original ? decodePreset(state.session.original) : null);
const unknown = (part) => Boolean(state.session?.unknown.has(part));

function log(line) {
  const pre = $("log");
  pre.textContent += `${new Date().toTimeString().slice(0, 8)} ${line}\n`;
  pre.scrollTop = pre.scrollHeight;
}

/**
 * The latest message goes to Activity (collapsed under the action bar). Failures also show in the red alert
 * line, which stays while a change waits for Retry and clears on the next success.
 */
let alertText = "";
function setStatus(text, kind = "") {
  $("status").textContent = text;
  $("status").className = `status ${kind}`;
  if (kind === "err") alertText = text;
  else if (!failedParts.size) alertText = "";
  renderAlert();
}

function renderAlert() {
  const waiting = failedParts.size > 0;
  const text = alertText || (waiting ? "A change didn't reach TERRA." : "");
  $("alert-text").textContent = text;
  $("alert").hidden = !text || !device() && !$("start").hidden;
  $("retry").hidden = !waiting || state.busy;
}

function editsFrom(record) {
  const p = decodePreset(record);
  return { notes: [...p.notes], fine: [...p.microtune], knobs: [...p.knobs], engine: p.engine };
}

function dirtyCounts() {
  const d = device();
  if (!d || !state.edits) return [0, 0];
  const e = state.edits;
  const scale = e.notes.filter((n, i) => n !== d.notes[i] || e.fine[i] !== d.microtune[i]).length;
  const sound = e.knobs.filter((k, i) => k !== d.knobs[i]).length + (e.engine !== d.engine ? 1 : 0);
  return [unknown("scale") ? "?" : scale, unknown("sound") ? "?" : sound];
}

// ---- rendering ---------------------------------------------------------------------------------

function boardView() {
  const d = device(), e = state.edits;
  const sel = (kind, i) => state.selected?.kind === kind && state.selected.index === i;
  const played = d ? playedSensors(state.held, d) : new Set(); // device notes: what TERRA plays now
  const notes = Array.from({ length: 12 }, (_, i) => {
    if (!d) return { title: `Sensor ${i + 1}`, note: null, edited: false, selected: false, unknown: false };
    const raw = e.notes[i];
    const sends = valid(raw, 0, 127) ? pretty(noteLabel(raw, d.pitchShifter)) : "?";
    const edited = raw !== d.notes[i] || e.fine[i] !== d.microtune[i];
    return {
      title: `Sensor ${i + 1}: raw ${valid(raw, 0, 127) ? raw : "?"}, sends ${sends}`,
      note: sends === "?" ? "?" : sends.split(" ")[1], // name only on the sensor; number in tooltip and popover
      // degree relative to sensor 1 (the key on TERRA), from the edits so it follows unsent changes
      degree: valid(raw, 0, 127) && valid(e.notes[0], 0, 127) ? degreeName(raw, e.notes[0]) : null,
      edited, selected: sel("note", i), unknown: unknown("scale"), played: played.has(i),
    };
  });
  const knobs = KNOB_NAMES.map((name, k) => {
    if (!d) return { name, value: null, edited: false, selected: false, unknown: false };
    const v = e.knobs[k];
    return { name, value: valid(v, 0, 255) ? v : null, edited: v !== d.knobs[k], selected: sel("knob", k), unknown: unknown("sound") };
  });
  return { dim: !d, notes, knobs, dynamic: state.dynamic, fxLed: Boolean(d && fxLedLit(d)),
    powerLed: Boolean(d && state.conn.kind === "midi" && state.answering) };
}

function renderBoardOnly() {
  const focused = document.activeElement?.closest?.("[data-note],[data-knob]");
  const key = focused && (focused.dataset.note !== undefined ? `[data-note="${focused.dataset.note}"]` : `[data-knob="${focused.dataset.knob}"]`);
  $("board").innerHTML = renderBoard(boardView());
  if (key) $("board").querySelector(key)?.focus();
}

function renderBar() {
  const loaded = Boolean(device());
  $("read").disabled = state.busy;
  $("read").setAttribute("aria-busy", String(state.busy)); // the refresh icon spins while TERRA is asked
  for (const id of ["scale-menu", "engine-menu", "presets-menu", "restore"]) $(id).disabled = state.busy || !loaded;
  renderAlert(); // failures and Retry
  $("conn").disabled = state.busy;
  const d = device();
  $("live-info").hidden = !d;
  if (d) {
    const pending = state.edits && state.edits.engine !== d.engine ? ` → ${engineName(state.edits.engine)} (unsent)` : "";
    $("live-engine").textContent = engineName(d.engine) + pending;
    $("live-engine").title = decodeEngine(d.engine).engine.tagline;
    const match = currentPreset(); // known once the preset list has been read
    $("live-preset").hidden = !match;
    $("live-preset-name").textContent = match ? presetLabel(match) : "";
    $("live-variation").textContent = d.variation;
    $("live-fx").textContent = Number(d.echo);
    $("live-gyro").textContent = d.gyroSensitivity;
    $("live-info").classList.toggle("changed", Date.now() - state.changedAt < 2000);
  }
  $("conn-name").textContent = state.conn.label;
  $("conn").classList.toggle("midi", state.conn.kind === "midi");
}

function render() {
  renderBoardOnly();
  renderBar();
  updatePopover();
  if (!$("engine-panel").hidden && device()) renderEnginePanel(); // keeps "on TERRA now" current
  if (!$("presets-panel").hidden && device()) markLoadedPreset();
}

let frame = 0;
function renderSoon() { // at most once per animation frame: knob CCs can arrive very fast
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    render();
  });
}

// ---- popover -------------------------------------------------------------------------------------

function stepper(field, value, min, max, label) {
  return `<div class="field"><label for="pop-${field}">${label}</label><div class="step" data-wrap="${field}">
    <button type="button" data-step="-1" data-field="${field}" aria-label="${label} down">−</button>
    <input id="pop-${field}" data-field="${field}" type="number" inputmode="numeric" min="${min}" max="${max}" step="1" value="${value}">
    <button type="button" data-step="1" data-field="${field}" aria-label="${label} up">+</button></div></div>`;
}

function openPopover(kind, index) {
  if (!device()) return;
  state.selected = { kind, index };
  const pop = $("popover");
  const e = state.edits;
  if (kind === "note") {
    pop.innerHTML = `<h3>Sensor ${index + 1} <small id="pop-state"></small><button type="button" class="close" aria-label="Close">×</button></h3>
      ${stepper("note", e.notes[index], 0, 127, "Note (raw)")}
      <div class="kv">Sends <b id="pop-sends"></b></div>
      ${stepper("fine", e.fine[index], -128, 127, "Fine (raw)")}
      <div class="kv">Device <b id="pop-device"></b> · Original <b id="pop-original"></b></div>
      <p class="hint">Fine is a raw signed offset, not cents. Sends = raw + 12 (60 = C3).</p>`;
  } else {
    pop.innerHTML = `<h3>${KNOB_NAMES[index]} <small id="pop-state"></small><button type="button" class="close" aria-label="Close">×</button></h3>
      ${stepper("knob", e.knobs[index], 0, 255, "Value")}
      <div class="kv">Device <b id="pop-device"></b> · Original <b id="pop-original"></b> · byte ${26 + index}</div>
      <p class="hint">Drag the knob or scroll on it; changes are sent to TERRA as you go.</p>`;
  }
  pop.hidden = false;
  render();
  placePopover();
  pop.querySelector("input").focus();
}

function closePopover() {
  if ($("popover").hidden) return;
  const sel = state.selected;
  $("popover").hidden = true;
  state.selected = null;
  render();
  if (sel) $("board").querySelector(sel.kind === "note" ? `[data-note="${sel.index}"]` : `[data-knob="${sel.index}"]`)?.focus();
}

function placePopover() {
  const sel = state.selected, pop = $("popover");
  if (!sel || pop.hidden) return;
  const el = $("board").querySelector(sel.kind === "note" ? `[data-note="${sel.index}"]` : `[data-knob="${sel.index}"]`);
  if (!el) return;
  const stage = $("stage").getBoundingClientRect(), r = el.getBoundingClientRect();
  let left = r.right - stage.left + 12;
  if (left + pop.offsetWidth > stage.width) left = r.left - stage.left - pop.offsetWidth - 12;
  const top = Math.min(Math.max(r.top - stage.top - 40, 0), stage.height - pop.offsetHeight);
  pop.style.left = `${Math.max(left, 0)}px`;
  pop.style.top = `${top}px`;
}

/** `typing`: the field the user is typing in; its text is left alone. */
function updatePopover(typing = null) {
  const sel = state.selected, pop = $("popover");
  if (!sel || pop.hidden) return;
  const d = device(), o = original(), e = state.edits;
  const set = (id, text) => { const el = pop.querySelector(`#${id}`); if (el) el.textContent = text; };
  const syncInput = (field, value, edited, ok) => {
    const input = pop.querySelector(`#pop-${field}`);
    if (field !== typing && !Number.isNaN(value)) input.value = value;
    const wrap = pop.querySelector(`[data-wrap="${field}"]`);
    wrap.classList.toggle("edited", edited);
    wrap.classList.toggle("invalid", !ok);
  };
  const i = sel.index;
  if (sel.kind === "note") {
    const raw = e.notes[i], fine = e.fine[i];
    syncInput("note", raw, raw !== d.notes[i], valid(raw, 0, 127));
    syncInput("fine", fine, fine !== d.microtune[i], valid(fine, -128, 127));
    set("pop-sends", valid(raw, 0, 127) ? pretty(noteLabel(raw, d.pitchShifter)) : "?");
    set("pop-device", unknown("scale") ? "unknown" : `${d.notes[i]} / ${fmtFine(d.microtune[i])}`);
    set("pop-original", `${o.notes[i]} / ${fmtFine(o.microtune[i])}`);
    set("pop-state", raw !== d.notes[i] || fine !== d.microtune[i] ? "edited" : "");
  } else {
    const v = e.knobs[i];
    syncInput("knob", v, v !== d.knobs[i], valid(v, 0, 255));
    set("pop-device", unknown("sound") ? "unknown" : `${d.knobs[i]}`);
    set("pop-original", `${o.knobs[i]}`);
    set("pop-state", v !== d.knobs[i] ? "edited" : "");
  }
}

/** An edit made in the editor: shown at once and sent to TERRA (typing waits for a pause). */
function setEdit(field, index, value, typing = false) {
  const key = { note: "notes", fine: "fine", knob: "knobs" }[field];
  state.edits[key][index] = value;
  renderBoardOnly();
  renderBar();
  updatePopover(typing ? field : null);
  scheduleSend(field === "knob" ? "sound" : "scale", typing ? TYPING_SEND_MS : 0);
}

$("popover").addEventListener("input", (ev) => {
  const field = ev.target.dataset.field;
  if (!field || !state.selected) return;
  const text = ev.target.value.trim();
  setEdit(field, state.selected.index, text === "" ? NaN : Number(text), true);
});
$("popover").addEventListener("click", (ev) => {
  if (ev.target.closest(".close")) return closePopover();
  const btn = ev.target.closest("[data-step]");
  if (!btn || !state.selected) return;
  const field = btn.dataset.field, i = state.selected.index;
  const [lo, hi, cur] = { note: [0, 127, state.edits.notes[i]], fine: [-128, 127, state.edits.fine[i]], knob: [0, 255, state.edits.knobs[i]] }[field];
  if (!Number.isInteger(cur)) return;
  setEdit(field, i, Math.min(hi, Math.max(lo, cur + Number(btn.dataset.step))));
});
/** Close the popover and every panel except `keep` ("scale" | "engine" | "presets"). */
function closePanels(keep = null) {
  closePopover();
  if (keep !== "scale") closeScalePanel();
  if (keep !== "engine") closeEnginePanel();
  if (keep !== "presets") closePresetsPanel();
}

document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") closePanels();
});
document.addEventListener("pointerdown", (ev) => {
  const t = ev.target;
  if (!$("start").hidden) { // the greyed backdrop is the page behind the card
    if (device() && !t.closest("#start")) $("start").hidden = true;
    return;
  }
  const menus = "#scale-menu, #engine-menu, #presets-menu"; // their own click opens or switches the panel
  if (!$("scale-panel").hidden && !t.closest(`#scale-panel, ${menus}`)) closeScalePanel();
  if (!$("engine-panel").hidden && !t.closest(`#engine-panel, ${menus}`)) closeEnginePanel();
  if (!$("presets-panel").hidden && !t.closest(`#presets-panel, ${menus}`)) closePresetsPanel();
  if (!$("popover").hidden && !t.closest("#popover, [data-note], [data-knob]")) closePopover();
});
window.addEventListener("resize", placePopover);

// ---- scale menu ----------------------------------------------------------------------------------

// Octave as in the note names: sensor 1 sends raw + 12, named with 60 = C3, so octave o means raw 12 * (o + 1) + key.
const scaleRoot = () => 12 * (Number($("sc-octave").value) + 1) + Number($("sc-key").value);

function savedScaleChoice() {
  try {
    const saved = JSON.parse(localStorage.getItem(SCALE_STORE_KEY));
    if (saved && saved.scale in SCALES && saved.layout in LAYOUTS) return saved;
  } catch {
    // unreadable entry: use the defaults below
  }
  return { scale: "Harmonic minor", layout: "classic" };
}

function openScalePanel() {
  const d = device();
  if (!d || state.busy) return;
  closePanels("scale");
  const raw = Number.isInteger(state.edits.notes[0]) ? state.edits.notes[0] : d.notes[0]; // keep sensor 1's register
  const saved = savedScaleChoice();
  $("sc-key").innerHTML = KEYS.map((k, i) => `<option value="${i}">${k}</option>`).join("");
  $("sc-octave").innerHTML = [-1, 0, 1, 2, 3, 4, 5, 6, 7].map((o) => `<option value="${o}">${o}</option>`).join("");
  $("sc-scale").innerHTML = Object.keys(SCALES).map((s) => `<option>${s}</option>`).join("");
  $("sc-layout").innerHTML = Object.entries(LAYOUTS).map(([id, l]) => `<option value="${id}">${l.name}</option>`).join("");
  $("sc-key").value = raw % 12;
  $("sc-octave").value = Math.min(7, Math.max(-1, Math.floor(raw / 12) - 1));
  $("sc-scale").value = saved.scale;
  $("sc-layout").value = saved.layout;
  $("scale-panel").hidden = false;
  updateScalePreview();
  $("sc-key").focus();
}

function closeScalePanel() {
  if ($("scale-panel").hidden) return;
  $("scale-panel").hidden = true;
  $("scale-menu").focus({ preventScroll: true });
}

/** Notes for the current menu choice, or null (with the reason shown) when it can't be placed. */
function updateScalePreview() {
  const scale = $("sc-scale").value;
  for (const option of $("sc-layout").options) option.disabled = !layoutFits(option.value, scale);
  if (!layoutFits($("sc-layout").value, scale)) $("sc-layout").value = "ascending";
  $("sc-hint").textContent = LAYOUTS[$("sc-layout").value].hint;
  let notes = null;
  try {
    notes = layoutNotes(scaleRoot(), scale, $("sc-layout").value);
    $("sc-error").textContent = "";
  } catch (e) {
    $("sc-error").textContent = e.message;
  }
  const ps = device().pitchShifter;
  $("sc-preview").innerHTML = notes
    ? notes.map((n, i) => `<li><b>${i + 1}</b>${pretty(noteLabel(n, ps)).split(" ")[1] ?? `raw ${n}`}</li>`).join("")
    : "";
  return notes;
}

/** A change in the form: show it and send it to TERRA straight away (the form stays open). */
function applyScaleChoice() {
  const notes = updateScalePreview();
  if (!notes) return; // shown in the form; nothing is sent
  const scale = $("sc-scale").value, layout = $("sc-layout").value;
  state.edits.notes = notes;
  state.edits.fine = Array(12).fill(0);
  localStorage.setItem(SCALE_STORE_KEY, JSON.stringify({ scale, layout }));
  log(`scale menu: ${KEYS[Number($("sc-key").value)]} ${scale}, ${LAYOUTS[layout].name}`);
  render();
  scheduleSend("scale");
}

for (const id of ["sc-key", "sc-octave", "sc-scale", "sc-layout"]) $(id).addEventListener("change", applyScaleChoice);
$("scale-menu").addEventListener("click", openScalePanel);
$("sc-close").addEventListener("click", closeScalePanel);
$("sc-done").addEventListener("click", closeScalePanel);

// ---- engine browser ------------------------------------------------------------------------------

// Inside the panel: the engine byte being chosen (with the low-rate bit) and the group tab shown.
const enginePick = { value: 0, tab: 0 };

function openEnginePanel() {
  if (!device() || state.busy) return;
  closePanels("engine");
  enginePick.value = state.edits.engine;
  enginePick.tab = decodeEngine(enginePick.value).engine.group;
  $("engine-panel").hidden = false;
  renderEnginePanel();
  $("en-tabs").querySelector('[aria-selected="true"]').focus();
}

function closeEnginePanel() {
  if ($("engine-panel").hidden) return;
  $("engine-panel").hidden = true;
  $("engine-menu").focus({ preventScroll: true });
}

function renderEnginePanel() {
  const focused = document.activeElement?.closest?.("#engine-panel [data-value], #engine-panel [data-tab]");
  const focusKey = focused && (focused.dataset.value !== undefined ? `[data-value="${focused.dataset.value}"]`
    : `[data-tab="${focused.dataset.tab}"]`);
  const onTerra = device().engine & ~LOW_RATE;
  const { engine: picked, lowRate } = decodeEngine(enginePick.value);
  $("en-tabs").innerHTML = GROUPS.map((g, i) =>
    `<button type="button" role="tab" data-tab="${i}" aria-selected="${i === enginePick.tab}">${g.name}</button>`).join("");
  $("en-about").textContent = GROUPS[enginePick.tab].about;
  $("en-cards").innerHTML = ENGINES.filter((e) => e.group === enginePick.tab).map((e) => {
    const cls = ["en-card", e === picked && "picked", e.value === onTerra && "now"].filter(Boolean).join(" ");
    const now = e.value === onTerra ? ' · <span class="tag-now">on TERRA now</span>' : "";
    return `<button type="button" class="${cls}" data-value="${e.value}" aria-pressed="${e === picked}">`
      + `${triangleGlyph(engineLeds(e.value | (lowRate ? LOW_RATE : 0)))}`
      + `<span><b>${GROUPS[e.group].name} ${e.index}${now}</b>`
      + `<span class="en-tl" title="${escapeHtml(e.tagline)}">${escapeHtml(e.tagline)}</span></span></button>`;
  }).join("");
  const rows = ["=", "*", "(", ")", "A", "B", "C", "D"].filter((k) => picked.controls[k])
    .map((k) => `<dt>${k}</dt><dd>${escapeHtml(picked.controls[k])}</dd>`).join("");
  $("en-detail").innerHTML = `<div class="title">${triangleGlyph(engineLeds(enginePick.value), 48)}`
    + `<div><b>${engineName(enginePick.value)}</b><div class="muted">${escapeHtml(picked.voices)}</div></div></div>`
    + `<p class="tagline">${escapeHtml(picked.tagline)}</p><dl>${rows}<dt>G</dt><dd>${escapeHtml(picked.gyro)}</dd></dl>`
    + (picked.keyboard ? `<p class="muted">${escapeHtml(picked.keyboard)}</p>` : "");
  $("en-low").checked = lowRate;
  if (focusKey) $("engine-panel").querySelector(focusKey)?.focus(); // redraws must not steal keyboard focus
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

$("engine-menu").addEventListener("click", openEnginePanel);
$("en-close").addEventListener("click", closeEnginePanel);
$("en-done").addEventListener("click", closeEnginePanel);
$("en-tabs").addEventListener("click", (ev) => {
  const tab = ev.target.closest("[data-tab]");
  if (!tab) return;
  enginePick.tab = Number(tab.dataset.tab);
  renderEnginePanel();
  $("en-tabs").querySelector(`[data-tab="${enginePick.tab}"]`).focus();
});
$("en-cards").addEventListener("click", (ev) => {
  const card = ev.target.closest("[data-value]");
  if (!card) return;
  pickEngine(Number(card.dataset.value) | (enginePick.value & LOW_RATE));
  $("en-cards").querySelector(`[data-value="${card.dataset.value}"]`).focus();
});
$("en-low").addEventListener("change", (ev) => {
  pickEngine((enginePick.value & ~LOW_RATE) | (ev.target.checked ? LOW_RATE : 0));
});
/** A card or the low-rate switch: show it and send it to TERRA straight away (the browser stays open). */
function pickEngine(value) {
  enginePick.value = value;
  renderEnginePanel();
  if (state.edits.engine === value) return;
  state.edits.engine = value;
  log(`engine browser: ${engineName(value)}`);
  render();
  scheduleSend("sound");
}

// ---- preset list ---------------------------------------------------------------------------------
// The 96 saved slots, read from TERRA (read only) once per connection, searchable; a click loads one into
// the live preset with the two live writes. The saved slots are never written.

// list: [{ bank, slot, record, text, ... }] of used slots; empty: [{ bank, slot }]; saving: save mode (slot picker)
const presets = { list: null, empty: [], group: -1, query: "", saving: false, backedUp: false, current: null };
const GROUP_COLORS = ["var(--g0)", "var(--g1)", "var(--g2)", "var(--g3)"];

function describePreset(bank, slot, record) {
  const p = decodePreset(record);
  const { engine, lowRate } = decodeEngine(p.engine);
  const rootName = pretty(noteLabel(p.notes[0], 0)).split(" ")[1]?.replace(/-?\d+$/, "") ?? "?";
  const scale = describeScale(p.notes);
  const key = scale === "custom" ? `${rootName} custom` : `${rootName} ${scale.toLowerCase()}`;
  const extras = [p.microtune.some(Boolean) && "microtuned", p.pitchShifter && `pitch shifter ${p.pitchShifter}`].filter(Boolean);
  const name = `${GROUPS[engine.group].name} ${engine.index}${lowRate ? " · low rate" : ""}`;
  const own = descriptions[descriptionKey(record)] ?? "";
  const text = [`bank ${bank + 1}`, name, own, engine.tagline, key, ...extras].join(" ").toLowerCase();
  return { bank, slot, record, group: engine.group, name, tagline: engine.tagline, own, key, extras, text };
}

// ---- your descriptions (browser storage + a file next to every backup) ----------------------------

const DESCRIPTIONS_KEY = "terra-editor.descriptions";
const descriptions = (() => {
  try {
    return JSON.parse(localStorage.getItem(DESCRIPTIONS_KEY)) ?? {};
  } catch {
    return {}; // unreadable: start empty
  }
})();

function setDescription(record, text) {
  const key = descriptionKey(record);
  if (text.trim()) descriptions[key] = text.trim();
  else delete descriptions[key];
  localStorage.setItem(DESCRIPTIONS_KEY, JSON.stringify(descriptions));
  presets.list = presets.list.map((p) => (p.record === record ? describePreset(p.bank, p.slot, p.record) : p));
}

function downloadFile(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function openPresetsPanel() {
  if (!device() || state.busy) return;
  closePanels("presets");
  $("presets-panel").hidden = false;
  renderPresetFilters();
  if (presets.list) renderPresetRows();
  else readPresets();
  $("pr-search").focus();
}

function closePresetsPanel() {
  if ($("presets-panel").hidden) return;
  $("presets-panel").hidden = true;
  presets.saving = false;
  $("presets-menu").focus({ preventScroll: true });
}

async function readPresets() {
  const found = [], empty = [];
  $("pr-progress").hidden = false;
  $("pr-reload").disabled = true;
  const progress = (n) => {
    $("pr-fill").style.width = `${(100 * n) / 96}%`;
    $("pr-progress-text").textContent = `Reading presets from TERRA\u2026 ${n} / 96`;
  };
  progress(0);
  let n = 0;
  await run("Read presets", "06 Read Preset \u00d7 96 (saved slots, read only)", (s) => s.readSlots((bank, slot, record) => {
    progress(++n);
    if (record) found.push(describePreset(bank, slot, record));
    else empty.push({ bank, slot });
  }), () => {
    presets.list = found;
    presets.empty = empty;
    log(`RX 96 presets read: ${found.length} used`);
    setStatus(`Read ${found.length} presets from TERRA.`);
  }, { quiet: true });
  $("pr-progress").hidden = true;
  $("pr-reload").disabled = false;
  if (!presets.list) $("pr-progress-text").textContent = ""; // failed: the status line says why
  renderPresetRows();
}

function renderPresetFilters() {
  $("pr-groups").innerHTML = [-1, 0, 1, 2, 3].map((g) => `<button type="button" data-group="${g}" aria-pressed="${g === presets.group}">`
    + (g < 0 ? "All" : `<span class="gdot" style="background:${GROUP_COLORS[g]}"></span>${GROUPS[g].name}`) + "</button>").join("");
  $("pr-groups").querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", b.getAttribute("aria-pressed")));
}

function renderPresetRows() {
  const list = presets.list ?? [], saving = presets.saving;
  const words = presets.query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = saving // save mode: every slot in bank order, filters off
    ? [...list, ...presets.empty].sort((a, b) => a.bank * 16 + a.slot - (b.bank * 16 + b.slot))
    : list.filter((p) => (presets.group < 0 || p.group === presets.group) && words.every((w) => p.text.includes(w)));
  $("pr-count").textContent = presets.list ? `${list.length} of 96 slots used` : "";
  $("pr-rows").innerHTML = shown.map((p) => {
    const where = `${p.bank + 1} \u00b7 ${p.slot + 1}`;
    if (!p.record) {
      return `<tr class="empty"><td class="nowrap">${where}</td><td colspan="3">empty</td>`
        + `<td class="act"><button type="button" class="save" data-save="${p.bank},${p.slot}">Save here</button></td></tr>`;
    }
    return `<tr tabindex="0" data-index="${list.indexOf(p)}"><td class="nowrap">${where}</td>`
      + `<td class="nowrap"><span class="gdot" style="background:${GROUP_COLORS[p.group]}"></span>${escapeHtml(p.name)}</td>`
      + `<td class="nowrap">${escapeHtml(p.key)}${p.extras.length ? ` <span class="muted" title="${escapeHtml(p.extras.join(", "))}">\u00b5</span>` : ""}</td>`
      + `<td class="desc">${p.own ? `<span class="own">${escapeHtml(p.own)}</span>` : escapeHtml(p.tagline)}`
      + (saving ? "" : ` <button type="button" class="edit-desc" data-edit="${list.indexOf(p)}" title="Edit description" aria-label="Edit description">\u270e</button>`)
      + `</td><td class="act">${saving ? `<button type="button" class="save over" data-save="${p.bank},${p.slot}">Overwrite\u2026</button>`
      + ` <button type="button" class="save over" data-delete="${p.bank},${p.slot}">Delete\u2026</button>` : ""}</td></tr>`;
  }).join("");
  $("pr-empty").hidden = !presets.list || shown.length > 0;
  $("presets-panel").classList.toggle("saving", saving);
  $("pr-save-mode").textContent = saving ? "Done" : "Save or delete\u2026";
  $("pr-save-mode").setAttribute("aria-pressed", String(saving));
  $("pr-save-mode").disabled = !presets.list;
  for (const el of [$("pr-search"), ...$("pr-groups").querySelectorAll("button")]) el.disabled = saving;
  $("pr-foot").textContent = saving
    ? "Save here / Overwrite store the live preset (what TERRA plays now, read fresh) in that slot; Delete empties a slot. Every change is read back to check; the first one downloads a backup."
    : "Click a preset to load it into the live preset (the variation stays as it is). \u270e edits your description, kept in this browser and saved next to every backup.";
  markLoadedPreset();
}

// ---- saving --------------------------------------------------------------------------------------

/** Download the memory dump, and your descriptions next to it when there are any. */
function downloadBackup(smp) {
  const t = new Date(), pad = (n) => String(n).padStart(2, "0");
  const stem = `TERRA_BK_${t.getFullYear()}${pad(t.getMonth() + 1)}${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}`;
  downloadFile(`${stem}.smp`, smp, "application/octet-stream");
  if (Object.keys(descriptions).length) downloadFile(`${stem}.descriptions.json`, exportDescriptions(descriptions), "application/json");
  presets.backedUp = true;
  log(`backup of the whole memory downloaded as ${stem}.smp`);
  return `${stem}.smp`;
}

function backUp() {
  return run("Back up", "00 Read Dump 7F/7F (whole memory, read only)", (s) => s.readDump(), (smp) => {
    setStatus(`Backup downloaded: ${downloadBackup(smp)}.`);
  }, { quiet: true });
}

/** Store the live preset in a slot: backup first (once per session), fresh read, write, read-back check. */
async function savePreset(bank, slot) {
  if (state.busy) return;
  if (failedParts.size) {
    fail("Save preset", new Error("a change didn't reach TERRA yet: use Retry first, so the saved preset is what you hear"));
    return;
  }
  const where = `${bank + 1} \u00b7 ${slot + 1}`;
  const before = state.session.device.slice();
  const ok = await run("Save preset", `07 Write Preset to ${where} (after a fresh read; read back afterwards)`, async (s) => {
    if (!presets.backedUp) downloadBackup(await s.readDump()); // nothing is saved if the backup fails
    const record = await s.read();
    await s.saveToSlot(bank, slot, record);
    return record;
  }, (record) => {
    mergeFromTerra(before);
    const saved = describePreset(bank, slot, record);
    presets.list = [...presets.list.filter((q) => q.bank !== bank || q.slot !== slot), saved]
      .sort((a, b) => a.bank * 16 + a.slot - (b.bank * 16 + b.slot));
    presets.empty = presets.empty.filter((e) => e.bank !== bank || e.slot !== slot);
    presets.current = slotKey(saved);
    log(`RX saved to ${where} (${saved.name}): read-back identical`);
    setStatus(`Saved to ${where} (${saved.name}); read back: identical.`);
  });
  if (ok) presets.saving = false;
  renderPresetRows();
}

/** True on the second click within 4 s; the first click only arms the button ("Overwrite 2 · 5?"). */
function confirmTwice(button, question) {
  if (button.dataset.armed === "1") return true;
  const label = button.textContent;
  button.dataset.armed = "1";
  button.classList.add("armed");
  button.textContent = question;
  setTimeout(() => {
    if (!button.isConnected || button.dataset.armed !== "1") return;
    delete button.dataset.armed;
    button.classList.remove("armed");
    button.textContent = label;
  }, 4000);
  return false;
}

function onSaveButton(button) {
  const [bank, slot] = button.dataset.save.split(",").map(Number);
  const taken = presets.list.some((p) => p.bank === bank && p.slot === slot);
  if (taken && !confirmTwice(button, `Overwrite ${bank + 1} \u00b7 ${slot + 1}?`)) return;
  savePreset(bank, slot);
}

function onDeleteButton(button) {
  const [bank, slot] = button.dataset.delete.split(",").map(Number);
  if (confirmTwice(button, `Delete ${bank + 1} \u00b7 ${slot + 1}?`)) deletePreset(bank, slot);
}

/** Empty a slot: backup first (once per session), erase, read-back check. Stays in save/delete mode. */
async function deletePreset(bank, slot) {
  if (state.busy) return;
  const where = `${bank + 1} \u00b7 ${slot + 1}`;
  const gone = presets.list.find((p) => p.bank === bank && p.slot === slot);
  await run("Delete preset", `07 Write Preset (erased) to ${where}, read back`, async (s) => {
    if (!presets.backedUp) downloadBackup(await s.readDump()); // nothing is deleted if the backup fails
    await s.eraseSlot(bank, slot);
  }, () => {
    presets.list = presets.list.filter((p) => p !== gone);
    presets.empty = [...presets.empty, { bank, slot }];
    if (presets.current === `${bank},${slot}`) presets.current = null;
    log(`RX deleted ${where} (${gone?.name ?? "?"}): read back empty`);
    setStatus(`Deleted ${where} (${gone?.name ?? "?"}); read back: empty.`);
  });
  renderPresetRows();
}

/** Edit a description in place: Enter saves, Escape cancels, an empty text restores the manual's tagline. */
function editDescription(button) {
  const p = presets.list[Number(button.dataset.edit)];
  const cell = button.closest("td");
  cell.innerHTML = `<input class="desc-input" type="text" maxlength="200" placeholder="${escapeHtml(p.tagline)}" aria-label="Description">`;
  const input = cell.querySelector("input");
  input.value = p.own;
  input.focus();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    if (save && input.value.trim() !== p.own) {
      setDescription(p.record, input.value);
      log(`description of ${p.bank + 1} \u00b7 ${p.slot + 1}: ${input.value.trim() || "(manual's tagline)"}`);
    }
    renderPresetRows();
  };
  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation(); // keys typed here never load the row's preset
    if (ev.key === "Enter") finish(true);
    if (ev.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
}

/**
 * Fields in which a saved record differs from the live one, with both values. Compared: notes, pitch-shifter
 * bits, fine offsets, engine, FX flag and gyro. Not compared: knobs (the pots drift) and the variation.
 */
function presetDifferences(r, live) {
  const diffs = [];
  const sensors = (pick) => [...Array(12).keys()].filter((i) => pick(r, i) !== pick(live, i)).map((i) => i + 1);
  const notes = sensors((x, i) => x[i] & 0x7f);
  if (notes.length) diffs.push(`notes of sensor ${notes.join(", ")}`);
  if (sensors((x, i) => x[i] >> 7).length) diffs.push("pitch-shifter index");
  const fine = sensors((x, i) => x[12 + i]);
  if (fine.length) diffs.push(`fine of sensor ${fine.join(", ")}`);
  if ((r[24] & 0x3f) !== (live[24] & 0x3f)) diffs.push(`engine (saved ${engineName(r[24] & 0x3f)}, live ${engineName(live[24] & 0x3f)})`);
  if ((r[24] & 0x40) !== (live[24] & 0x40)) diffs.push(`FX flag (saved ${(r[24] >> 6) & 1}, live ${(live[24] >> 6) & 1})`);
  if ((r[25] & 0x07) !== (live[25] & 0x07)) diffs.push(`gyro (saved ${r[25] & 7}, live ${live[25] & 7})`);
  return diffs;
}

/** Saved presets whose scale and sound settings equal the live preset (knobs aside: they drift with the pots). */
function matchingPresets() {
  const live = state.session?.device;
  if (!live || !presets.list) return [];
  return presets.list.filter(({ record }) => presetDifferences(record, live).length === 0);
}

/** The saved preset closest to the live one (fewest differing fields) and how it differs; null without a list. */
function closestPreset() {
  const live = state.session?.device;
  if (!live || !presets.list?.length) return null;
  return presets.list.map((p) => ({ preset: p, diffs: presetDifferences(p.record, live) }))
    .reduce((best, c) => (c.diffs.length < best.diffs.length ? c : best));
}

const presetLabel = (p) => `${p.bank + 1} \u00b7 ${p.slot + 1}`;

/** Mark the matching rows; when the match changes (e.g. a preset loaded on TERRA), scroll it into view. */
const slotKey = (p) => `${p.bank},${p.slot}`;

/**
 * The one saved preset that is "on TERRA now": the slot last loaded or saved (presets.current) while it still
 * matches the live preset; otherwise the first matching slot (identical copies can't be told apart from what
 * TERRA reports). null when nothing matches.
 */
function currentPreset() {
  const matches = matchingPresets();
  const current = matches.find((p) => slotKey(p) === presets.current) ?? matches[0] ?? null;
  if (current) presets.current = slotKey(current);
  return current;
}

/** Mark the current preset's row; when it changes (e.g. a preset loaded on TERRA), scroll it into view. */
function markLoadedPreset() {
  const current = currentPreset();
  let row = null;
  for (const r of $("pr-rows").rows) {
    const same = Boolean(current) && presets.list[Number(r.dataset.index)] === current;
    r.classList.toggle("now", same);
    r.title = same ? "On TERRA now (scale and sound match the live preset)" : "";
    if (same) row = r;
  }
  const key = current ? slotKey(current) : "";
  if (key !== presets.shownMatch) {
    presets.shownMatch = key;
    row?.scrollIntoView({ block: "nearest" });
  }
}

function loadPreset(p) {
  const where = `bank ${p.bank + 1} \u00b7 slot ${p.slot + 1} (${p.name})`;
  run("Load preset", `0B Write Scale + 09 Write Sound 7F/7F from ${where}`, (s) => s.loadRecord(p.record), (results) => {
    const now = editsFrom(state.session.device);
    for (const r of results) {
      log(r.ok ? `RX ${r.part}: ACK` : `FAILED ${r.part}: ${r.error.message}`);
      if (r.ok && r.part === "scale") Object.assign(state.edits, { notes: now.notes, fine: now.fine });
      if (r.ok && r.part === "sound") Object.assign(state.edits, { knobs: now.knobs, engine: now.engine });
      if (!r.ok) failedParts.add(r.part);
    }
    if (results.every((r) => r.ok)) {
      presets.current = slotKey(p);
      setStatus(`Loaded ${where} into the live preset.`);
    }
    else setStatus(`Load PARTIAL: ${results.map((r) => `${r.part} ${r.ok ? "loaded" : `NOT loaded: ${r.error.message}`}`).join(", ")}.`, "err");
  });
}

$("presets-menu").addEventListener("click", openPresetsPanel);
$("pr-close").addEventListener("click", closePresetsPanel);
$("pr-reload").addEventListener("click", () => { if (!state.busy) readPresets(); });
$("pr-search").addEventListener("input", (ev) => {
  presets.query = ev.target.value;
  renderPresetRows();
});
$("pr-groups").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-group]");
  if (!b) return;
  presets.group = Number(b.dataset.group);
  renderPresetFilters();
  renderPresetRows();
});
$("pr-rows").addEventListener("click", (ev) => {
  const save = ev.target.closest("[data-save]");
  if (save) return onSaveButton(save);
  const del = ev.target.closest("[data-delete]");
  if (del) return onDeleteButton(del);
  const edit = ev.target.closest("[data-edit]");
  if (edit) return editDescription(edit);
  if (ev.target.closest(".desc-input")) return;
  const row = ev.target.closest("tr[data-index]");
  if (row && !presets.saving && !state.busy) loadPreset(presets.list[Number(row.dataset.index)]);
});
$("pr-save-mode").addEventListener("click", () => {
  presets.saving = !presets.saving;
  renderPresetRows();
});
$("pr-backup").addEventListener("click", () => { if (!state.busy && device()) backUp(); });
$("pr-import").addEventListener("click", () => $("pr-import-file").click());
$("pr-import-file").addEventListener("change", async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = "";
  if (!file) return;
  try {
    const found = importDescriptions(await file.text());
    Object.assign(descriptions, found);
    localStorage.setItem(DESCRIPTIONS_KEY, JSON.stringify(descriptions));
    if (presets.list) presets.list = presets.list.map((p) => describePreset(p.bank, p.slot, p.record));
    const n = Object.keys(found).length;
    const matched = presets.list?.filter((p) => descriptionKey(p.record) in found).length ?? 0;
    setStatus(`Imported ${n} description${n === 1 ? "" : "s"} from ${file.name}; ${matched} of them belong to presets on TERRA now.`);
    renderPresetRows();
  } catch (e) {
    fail("Import descriptions", e);
  }
});
$("pr-rows").addEventListener("keydown", (ev) => {
  const row = ev.target.closest("tr[data-index]");
  if (!row) return;
  if (ev.key === "Enter" || ev.key === " ") {
    ev.preventDefault();
    if (!state.busy && !presets.saving) loadPreset(presets.list[Number(row.dataset.index)]);
  } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    (ev.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling)?.focus();
  }
});

// ---- board interaction ---------------------------------------------------------------------------

function nudgeKnob(k, delta) {
  const d = device();
  const cur = Number.isInteger(state.edits.knobs[k]) ? state.edits.knobs[k] : d.knobs[k];
  setEdit("knob", k, Math.min(255, Math.max(0, cur + delta)));
}

$("board").addEventListener("click", (ev) => {
  const sensor = ev.target.closest("[data-note]");
  if (sensor) openPopover("note", Number(sensor.dataset.note));
});

$("board").addEventListener("pointerdown", (ev) => {
  const knob = ev.target.closest("[data-knob]");
  if (!knob || !device() || ev.button !== 0) return;
  ev.preventDefault();
  const k = Number(knob.dataset.knob), startY = ev.clientY;
  const start = Number.isInteger(state.edits.knobs[k]) ? state.edits.knobs[k] : device().knobs[k];
  let moved = false;
  const move = (e) => {
    const steps = Math.round((startY - e.clientY) / PX_PER_STEP);
    if (Math.abs(startY - e.clientY) > 3) moved = true;
    if (moved) setEdit("knob", k, Math.min(255, Math.max(0, start + steps))); // local edit only, no MIDI
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (!moved) openPopover("knob", k);
    else placePopover();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
});

$("board").addEventListener("wheel", (ev) => {
  const knob = ev.target.closest("[data-knob]");
  if (!knob || !device()) return;
  ev.preventDefault();
  nudgeKnob(Number(knob.dataset.knob), (ev.deltaY < 0 ? 1 : -1) * (ev.shiftKey ? 10 : 1));
}, { passive: false });

$("board").addEventListener("keydown", (ev) => {
  const sensor = ev.target.closest("[data-note]"), knob = ev.target.closest("[data-knob]");
  if ((ev.key === "Enter" || ev.key === " ") && (sensor || knob)) {
    ev.preventDefault();
    if (sensor) openPopover("note", Number(sensor.dataset.note));
    else openPopover("knob", Number(knob.dataset.knob));
  } else if (knob && ["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"].includes(ev.key)) {
    ev.preventDefault();
    nudgeKnob(Number(knob.dataset.knob), (ev.key === "ArrowUp" || ev.key === "ArrowRight" ? 1 : -1) * (ev.shiftKey ? 10 : 1));
  }
});

// ---- connection / start card ---------------------------------------------------------------------

const DEMO_CONN = { kind: "demo", label: DEMO_LABEL };

/** The MIDI connection chosen in the card's dropdowns. */
function midiConnection() {
  const inSel = $("midi-in"), outSel = $("midi-out");
  if (!inSel.value || !outSel.value) throw new Error("No MIDI ports found. Connect TERRA, then click TERRA over MIDI again.");
  const inName = inSel.selectedOptions[0].text, outName = outSel.selectedOptions[0].text;
  const label = inName === outName ? inName : `${inName} / ${outName}`;
  return { kind: "midi", inId: inSel.value, outId: outSel.value, inName, outName, label };
}

function savedConnection() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) ?? null;
  } catch {
    return null; // unreadable entry: start from the defaults
  }
}

function saveConnection(conn) {
  const { kind, inId, outId, inName, outName } = conn;
  localStorage.setItem(STORE_KEY, JSON.stringify(kind === "demo" ? { kind } : { kind, inId, outId, inName, outName }));
}

const connKey = (c) => (c.kind === "demo" ? "demo" : `${c.inId}|${c.outId}`);

// ---- live input from TERRA -----------------------------------------------------------------------

/** Knob CCs move the board knob at once (estimate), then a read-back gives the exact byte. */
function onTerraMessage(data) {
  state.lastChannelAt = Date.now();
  if (!$("midi-off").hidden) $("midi-off").hidden = true; // MIDI arrives: the output is on
  const msg = parseChannelMessage(data);
  if (msg?.type === "cc" && msg.a in DYNAMIC_CC) { // A-D: no preset needed
    state.dynamic[DYNAMIC_CC[msg.a]] = msg.b;
    renderSoon();
    return;
  }
  if (msg && updateHeld(state.held, msg)) { // notes: tracked by note number, mapped to sensors when drawn
    if (msg.type === "noteon") logNote(msg);
    renderSoon();
    return;
  }
  const d = device();
  if (!msg || !d || !state.edits) return;
  if (msg.type === "cc" && msg.a in KNOB_CC) {
    const k = KNOB_CC[msg.a];
    state.edits.knobs[k] = ccToByte(msg.b); // the knob on TERRA wins over an unsent edit
    state.turned.add(k);
    clearTimeout(state.syncTimer);
    state.syncTimer = setTimeout(syncTurnedKnobs, SYNC_AFTER_MS);
    renderSoon();
  }
}

/** Diagnostic: the first note after connecting, and each note number no sensor sends, go to the log. */
const loggedNotes = new Set();
function logNote(msg) {
  const d = device();
  const sensors = d ? [...playedSensors(new Map([[`${msg.channel}:${msg.a}`, 1]]), d)] : [];
  const first = loggedNotes.size === 0;
  if (sensors.length && !first) return;
  if (!sensors.length && loggedNotes.has(msg.a)) return;
  loggedNotes.add(msg.a);
  const expected = d ? d.notes.map((n) => n + SENT_NOTE_OFFSET).join(" ") : "no preset read yet";
  log(sensors.length
    ? `RX note ${msg.a} ch ${msg.channel + 1} -> sensor ${sensors.map((i) => i + 1).join(", ")}`
    : `RX note ${msg.a} ch ${msg.channel + 1} matches no sensor (sensors send: ${expected})`);
}

function syncTurnedKnobs() {
  if (!state.turned.size || !state.session) return;
  if (state.busy) {
    state.syncTimer = setTimeout(syncTurnedKnobs, SYNC_AFTER_MS);
    return;
  }
  const turned = [...state.turned];
  state.turned.clear();
  const before = state.session.device.slice();
  run("Read after knob turn", "06 Read Preset 7F/7F (knob turned on TERRA)", (s) => s.read(), () => {
    const settled = turned.filter((k) => !state.turned.has(k)); // still turning: the next read handles it
    mergeFromTerra(before, new Set(settled));
    const d = device();
    const what = settled.map((k) => `${KNOB_NAMES[k]} ${d.knobs[k]}`).join(", ");
    // Log only: the knobs on the board already move, and after a preset load on TERRA the knobs settle and
    // send CCs, so a status here would hide "TERRA loaded preset ...".
    log(`knob turned on TERRA: ${what} (read back)`);
  }, { quiet: true });
}

/**
 * After a read, carry changes made on TERRA into the edits: a field follows TERRA unless it holds an
 * unsent edit (the edit wins), except knobs in `force`, which were turned on TERRA itself.
 * Logs what changed and returns the list.
 */
function mergeFromTerra(before, force = new Set()) {
  const old = decodePreset(before), now = device(), e = state.edits;
  const changes = [];
  for (let i = 0; i < 12; i++) {
    if (now.notes[i] === old.notes[i] && now.microtune[i] === old.microtune[i]) continue;
    changes.push(`sensor ${i + 1} ${old.notes[i]}/${fmtFine(old.microtune[i])} → ${now.notes[i]}/${fmtFine(now.microtune[i])}`);
    if (e.notes[i] === old.notes[i] && e.fine[i] === old.microtune[i]) {
      e.notes[i] = now.notes[i];
      e.fine[i] = now.microtune[i];
    }
  }
  for (let k = 0; k < 6; k++) {
    if (now.knobs[k] !== old.knobs[k]) changes.push(`${KNOB_NAMES[k]} ${old.knobs[k]} → ${now.knobs[k]}`);
    if (force.has(k) || (now.knobs[k] !== old.knobs[k] && e.knobs[k] === old.knobs[k])) e.knobs[k] = now.knobs[k];
  }
  const fields = [["engine", "engine"], ["variation", "variation"], ["FX flag", "echo"], ["gyro", "gyroSensitivity"],
    ["pitch-shifter index", "pitchShifter"]];
  if (now.engine !== old.engine && e.engine === old.engine) e.engine = now.engine; // follows unless edited
  for (const [name, key] of fields) {
    if (now[key] === old[key]) continue;
    if (key === "engine") {
      changes.push(`engine ${engineName(old.engine)} → ${engineName(now.engine)}`);
      state.changedAt = Date.now();
      continue;
    }
    changes.push(`${name} ${Number(old[key])} → ${Number(now[key])}`);
    if (key !== "pitchShifter") state.changedAt = Date.now();
  }
  if (changes.length) log(`TERRA changed: ${changes.join(", ")}`);
  return changes;
}

// ---- follow TERRA (poll) -------------------------------------------------------------------------

function schedulePoll() {
  clearTimeout(state.pollTimer);
  if (state.follow && device()) state.pollTimer = setTimeout(pollOnce, POLL_MS);
}

/** Quiet read-only poll: no LED or button changes; a user action waits for it (see run). */
function pollOnce() {
  if (!state.follow || !device()) return;
  if (state.busy || state.polling || document.hidden) return schedulePoll();
  const before = state.session.device.slice();
  state.polling = state.session.read().then(
    () => {
      state.answering = true;
      const changes = mergeFromTerra(before);
      if (midiOutLooksOff(decodePreset(before).knobs, device().knobs, state.lastChannelAt, Date.now())) {
        if ($("midi-off").hidden) log("knob changed on TERRA without a MIDI message: its MIDI output looks off");
        $("midi-off").hidden = false;
      }
      const loaded = changes.length ? currentPreset() : null;
      if (loaded) setStatus(`TERRA loaded preset ${presetLabel(loaded)} (${loaded.name}).`); // details are in the log
      else if (changes.length) {
        setStatus(`Changed on TERRA: ${changes.join(", ")}.`);
        const near = closestPreset(); // diagnosis: why a preset load on TERRA isn't recognised
        if (near) log(`no saved preset matches exactly; closest ${presetLabel(near.preset)} (${near.preset.name}), differs in: ${near.diffs.join("; ")}`);
      }
    },
    (e) => {
      state.follow = false;
      if (e instanceof ReplyTimeout) state.answering = false;
      log(`FAILED follow TERRA: ${e.message}; following paused`);
      setStatus(`Lost contact with TERRA (${e.message}). Click \u27f3 to read again; following resumes then.`, "err");
    },
  ).finally(() => {
    state.polling = null;
    render();
    schedulePoll();
  });
}

function resetSession(reason) {
  state.session?.transport.close();
  state.session = null;
  state.sessionKey = null;
  state.edits = null;
  state.held.clear();
  loggedNotes.clear();
  state.lastChannelAt = 0;
  $("midi-off").hidden = true;
  failedParts.clear();
  presets.list = null; // another connection: another TERRA's presets
  presets.backedUp = false;
  presets.saving = false;
  presets.current = null;
  state.dynamic = [0, 0, 0, 0];
  state.turned.clear();
  clearTimeout(state.syncTimer);
  clearTimeout(state.pollTimer);
  closePopover();
  if (reason) {
    log(reason);
    setStatus(reason, "err");
  }
}

function ensureSession() {
  const key = connKey(state.conn);
  if (state.session && state.sessionKey === key) return state.session;
  resetSession();
  const transport = state.conn.kind === "demo"
    ? new DemoTerra({ latencyMs: DEMO_LATENCY_MS })
    : new WebMidiTransport(state.access, state.conn.inId, state.conn.outId);
  transport.onChannelMessage = onTerraMessage;
  state.session = new Session(transport);
  state.sessionKey = key;
  log(`opened ${state.conn.label}`);
  return state.session;
}

/** Keep the current choice; else the saved port (by id, then by name); else a TERRA port; else the first. */
function fillPorts() {
  const saved = savedConnection();
  const fill = (select, ports, savedId, savedName) => {
    const keep = select.value;
    select.innerHTML = ports.map((p) => `<option value="${p.id}">${p.name.replace(/[<&]/g, "")}</option>`).join("");
    const pick = [
      ports.find((p) => p.id === keep),
      ports.find((p) => p.id === savedId),
      ports.find((p) => p.name === savedName),
      ports.find((p) => /terra/i.test(p.name)),
      ports[0],
    ].find(Boolean);
    select.value = pick?.id ?? "";
  };
  fill($("midi-in"), portList(state.access.inputs), saved?.inId, saved?.inName);
  fill($("midi-out"), portList(state.access.outputs), saved?.outId, saved?.outName);
}

/** Ask for MIDI access if needed and list the ports in the MIDI card; false when MIDI isn't available. */
async function chooseMidi() {
  $("start-error").textContent = "";
  try {
    if (!state.access) {
      state.access = await requestMidi();
      state.access.addEventListener("statechange", (ev) => {
        fillPorts();
        const ours = state.conn.kind === "midi" && [state.conn.inId, state.conn.outId].includes(ev.port.id);
        if (ours && ev.port.state === "disconnected" && state.session) {
          resetSession(`MIDI port ${ev.port.name} disconnected: session reset, read again`);
          render();
        }
      });
    }
    fillPorts();
    $("midi-ports").hidden = false;
    return true;
  } catch (e) {
    $("start-error").textContent = `MIDI not available: ${e.message}`;
    $("midi-ports").hidden = true;
    return false;
  }
}

/** Open the editor on a connection: pick it, then read the live preset straight away. */
async function connect(kind) {
  if (state.busy) return;
  let conn = DEMO_CONN;
  if (kind === "midi") {
    if (!(await chooseMidi())) return;
    try {
      conn = midiConnection();
    } catch (e) {
      $("start-error").textContent = e.message;
      return;
    }
  }
  if (state.session && connKey(conn) !== state.sessionKey) resetSession("connection changed: session reset");
  state.conn = conn;
  saveConnection(conn);
  const card = $(kind === "midi" ? "card-midi" : "card-demo");
  card.setAttribute("aria-busy", "true");
  $("start-busy").textContent = `Reading the live preset from ${conn.label}\u2026`;
  $("start-error").textContent = "";
  try {
    await doRead();
  } finally {
    card.removeAttribute("aria-busy");
    $("start-busy").textContent = "";
  }
  // Read the saved presets in the background, so a preset loaded on TERRA is recognised right away.
  if (device() && !presets.list) readPresets();
}

for (const card of [$("card-midi"), $("card-demo")]) {
  card.addEventListener("click", (ev) => {
    if (!ev.target.closest("select, label")) connect(card.dataset.kind); // the port dropdowns have their own handler
  });
  card.addEventListener("keydown", (ev) => {
    if ((ev.key === "Enter" || ev.key === " ") && ev.target === card) {
      ev.preventDefault();
      connect(card.dataset.kind);
    }
  });
}
// Picking another port reads again with it, so a wrong first guess is one click away from right.
for (const id of ["midi-in", "midi-out"]) $(id).addEventListener("change", () => connect("midi"));

/** On load: show the saved MIDI ports without a prompt if Chrome already granted access. */
async function restoreConnection() {
  if (savedConnection()?.kind !== "midi") return;
  let granted = false;
  try {
    granted = (await navigator.permissions.query({ name: "midi", sysex: true })).state === "granted";
  } catch {
    granted = false; // no Permissions API for MIDI: ports show after a click on the MIDI card
  }
  if (granted) await chooseMidi();
}

function openStart() {
  if (state.busy) return;
  closePanels();
  const loaded = Boolean(device());
  $("start").hidden = false;
  $("start-cancel").hidden = !loaded;
  $("start-title").textContent = loaded ? "Connection" : "Connect to TERRA";
  $("card-midi").classList.toggle("current", loaded && state.conn.kind === "midi");
  $("card-demo").classList.toggle("current", loaded && state.conn.kind === "demo");
  if (state.access) fillPorts();
}

$("conn").addEventListener("click", openStart);
$("start-cancel").addEventListener("click", () => { $("start").hidden = true; });

// ---- actions -------------------------------------------------------------------------------------

// ---- sending edits to TERRA as they happen -------------------------------------------------------
// Every edit made in the editor is sent: scale edits with Write Scale, knob and engine edits with Write
// Sound. Knobs turned on TERRA itself are never sent back. One request at a time: edits made while a
// request runs are sent next, with their latest values, so a knob drag sends at the pace TERRA answers.

const TYPING_SEND_MS = 400; // typed numbers: wait for a pause, so "65" isn't sent as "6" first
const toSend = new Set(); // "scale" | "sound"
const failedParts = new Set(); // sections whose last send got a NAK or no reply: offered as Retry
let sendTimer = 0;

function scheduleSend(part, delayMs = 0) {
  toSend.add(part);
  clearTimeout(sendTimer);
  sendTimer = setTimeout(flushSends, delayMs);
}

function flushSends() {
  if (state.busy || !device()) return; // run() calls this again when it finishes
  // A sound write carries all six knobs: wait until a knob turned on TERRA has been read back.
  if (toSend.has("sound") && state.turned.size) {
    sendTimer = setTimeout(flushSends, SYNC_AFTER_MS);
    return;
  }
  const part = toSend.has("scale") ? "scale" : toSend.has("sound") ? "sound" : null;
  if (!part) return;
  toSend.delete(part);
  sendPart(part, { quiet: true });
}

/** Validate and send one section if it differs from TERRA. `quiet`: status only for the result. */
async function sendPart(part, { quiet = false } = {}) {
  const title = part === "scale" ? "Send scale" : "Send sound";
  const [scaleDirty, soundDirty] = dirtyCounts();
  if (quiet && !(part === "scale" ? scaleDirty : soundDirty)) return;
  let work, sent, what;
  try {
    if (part === "scale") {
      const notes = intsOrError(state.edits.notes, 0, 127, (i) => `sensor ${i + 1} note`);
      const fine = intsOrError(state.edits.fine, -128, 127, (i) => `sensor ${i + 1} fine`);
      work = (s) => s.applyScale(notes, fine);
      [sent, what] = ["0B Write Scale 7F/7F", "scale"];
    } else {
      const knobs = intsOrError(state.edits.knobs, 0, 255, (i) => KNOB_NAMES[i]);
      const engine = state.edits.engine;
      work = (s) => s.applySound(knobs, engine);
      [sent, what] = ["09 Write Sound 7F/7F", `sound (${engineName(engine)})`];
    }
  } catch (e) {
    if (quiet) setStatus(`Not sent yet: ${e.message}`, "err");
    else fail(title, e);
    return;
  }
  const ok = await run(title, sent, work, () => {
    log(`RX ${sent.slice(0, 2)} ACK`);
    setStatus(quiet ? `Sent ${what} to TERRA: ACK.` : `${title}: ACK. ${ACK_NOTE}.`);
  }, { quiet });
  if (ok === undefined) return; // another request was running: nothing was sent
  if (ok) failedParts.delete(part);
  else failedParts.add(part);
  if (ok && !failedParts.size) alertText = ""; // nothing left waiting: the failure is resolved
  renderBar();
}

/** One request: true when it succeeded, false when it failed, undefined when another was running. */
async function run(title, sent, work, done, { quiet = false } = {}) {
  if (state.busy) return undefined;
  try {
    ensureSession();
  } catch (e) {
    fail(title, e);
    return false;
  }
  state.busy = true;
  if (state.polling) await state.polling; // one request at a time: let a running poll finish
  log(`TX ${sent}`);
  if (!quiet) setStatus(`${title}: waiting for TERRA…`);
  render();
  try {
    const result = await work(state.session);
    // Restore reports per part instead of throwing: any part without a reply means no contact.
    state.answering = !(Array.isArray(result) && result.some((r) => r.error instanceof ReplyTimeout));
    done(result);
    return true;
  } catch (e) {
    if (e instanceof ReplyTimeout) state.answering = false;
    else if (e instanceof TerraError) state.answering = true; // NAK or bad reply: TERRA did answer
    fail(title, e);
    return false;
  } finally {
    state.busy = false;
    render();
    if (toSend.size) setTimeout(flushSends, 0); // edits made meanwhile
  }
}

function fail(title, error) {
  const kind = error instanceof TerraError || error.name === "Error" ? "" : `${error.name}: `;
  log(`FAILED ${title}: ${kind}${error.message}`);
  setStatus(`${title} failed: ${kind}${error.message}`, "err");
  if (!device()) $("start-error").textContent = `${title} failed: ${error.message}`;
  render();
}

function doRead() {
  return run("Read live preset", "06 Read Preset 7F/7F", (s) => s.read(), (record) => {
    const [scale, sound] = dirtyCounts();
    const replaced = (Number(scale) || 0) + (Number(sound) || 0);
    state.edits = editsFrom(record);
    failedParts.clear();
    const first = record.every((b, i) => b === state.session.original[i]);
    log(`RX 06 ACK, preset container CRC OK${first ? " (session original)" : ""}`);
    if (replaced) log(`read replaced ${replaced} unsent edit(s)`);
    setStatus(`Read live preset: reply and CRC OK.${first ? " Kept as session original." : ""}`);
    $("start").hidden = true;
    $("start-error").textContent = "";
    state.follow = true; // always on; paused only while TERRA doesn't answer
    schedulePoll();
  });
}

function intsOrError(values, lo, hi, what) {
  const bad = values.findIndex((v) => !valid(v, lo, hi));
  if (bad >= 0) throw new Error(`${what(bad)}: needs a whole number ${lo}..${hi}`);
  return [...values];
}

$("read").addEventListener("click", doRead);


$("retry").addEventListener("click", () => {
  for (const part of [...failedParts]) scheduleSend(part);
});

$("restore").addEventListener("click", () => {
  run("Restore original", "0B Write Scale, then 09 Write Sound 7F/7F (original)", (s) => s.restore(), (results) => {
    const o = editsFrom(state.session.original);
    for (const r of results) {
      log(r.ok ? `RX ${r.part}: ACK` : `FAILED ${r.part}: ${r.error.message}`);
      if (r.ok && r.part === "scale") Object.assign(state.edits, { notes: o.notes, fine: o.fine });
      if (r.ok && r.part === "sound") Object.assign(state.edits, { knobs: o.knobs, engine: o.engine });
    }
    if (results.every((r) => r.ok)) {
      setStatus(`Restore original: scale and sound ACKed. ${ACK_NOTE}.`);
    } else {
      const parts = results.map((r) => `${r.part} ${r.ok ? "restored (ACK)" : `NOT restored: ${r.error.message}`}`).join(", ");
      setStatus(`Restore original PARTIAL: ${parts}. Retry, or read.`, "err");
    }
  });
});

if (new URLSearchParams(location.search).has("debug")) window.terraDebug = state; // tests inject demo faults
render();
acceptDisclaimer().then(restoreConnection);

// Shows the use-at-your-own-risk dialog until it is accepted once; nothing connects before that.
function acceptDisclaimer() {
  if (localStorage.getItem(DISCLAIMER_KEY)) return Promise.resolve();
  const dialog = $("disclaimer");
  dialog.addEventListener("cancel", (e) => e.preventDefault()); // Escape does not count as accepting
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener("close", () => {
    localStorage.setItem(DISCLAIMER_KEY, new Date().toISOString());
    resolve();
  }));
}
