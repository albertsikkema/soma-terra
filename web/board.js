// Own SVG drawing of a TERRA (no SOMA photos): positions read from a SOMA product photo.
// Pure: returns an SVG string from a view object, so it can be tested without a DOM.

// viewBox 0 0 1160 1010
const OUTLINE = [[120, 80], [300, 40], [480, 8], [640, 30], [760, 60], [930, 130], [1060, 175], [1140, 280],
  [1105, 450], [1150, 650], [1060, 900], [900, 985], [700, 1000], [480, 1000], [280, 990], [170, 880], [60, 760],
  [12, 560], [70, 420], [95, 250], [80, 130]];
const KNOB_POS = [[335, 222], [400, 157], [482, 120], [580, 102], [676, 127], [760, 162], [820, 232]];
// Board slot -> editor knob index (record byte 26 + index), left to right. The 5th knob is Volume (user,
// 2026-12-01), not part of a preset; the other six follow the manual order ( ) = * / " (CC102-107), so slot 0
// is Param. Release (byte 31). Confirm FX Time / FX Mix in slots 6 / 7 by turning them (live CCs).
export const BOARD_KNOBS = [5, 0, 1, 2, null, 3, 4];
export const KNOB_SYMBOLS = ["(", ")", "≈", "☼", "Δ", "⊙", "✕"]; // per board slot
const LEDS = [[577, 205], [548, 252], [606, 252], [520, 302], [577, 302], [634, 302]];
// Small chrome sensors: [x, y, has an LED]. Only power and FX select have an LED; S, E, L, G around the
// triangle, the central tune sensor, the two hold and the four pitch-shift sensors have none (owner).
const SMALL = [
  [490, 212, false], [667, 212, false], [448, 267, false], [705, 270, false], // S, E, L, G
  [295, 292, true], [857, 300, true], // power (left end of the knob arc), FX select
  [535, 400, false], // tune (Ψ, tuning fork), centre
  [495, 560, false], [520, 757, false], // hold
  [450, 625, false], [474, 652, false], [492, 680, false], [508, 710, false], // pitch shift
];
const FX_SELECT = 5; // SMALL index: right end of the knob arc is the FX select sensor with its LED (owner)
const POWER = 4; // SMALL index: left end of the knob arc has the power LED (owner)
// Where the engraved number sits relative to each note sensor (dx, dy), as on the panel photo.
const NUMBER_AT = [[37, 2], [40, 12], [34, 24], [27, 34], [22, 37], [25, 36], [22, 34], [25, 35], [17, 39],
  [12, 44], [-8, 44], [-18, 44]];
const NOTES = [[605, 698], [565, 640], [595, 578], [588, 507], [658, 500], [725, 528], [648, 432], [715, 457],
  [743, 395], [808, 422], [878, 413], [920, 468]];
const DYN = [[262, 405], [347, 395], [421, 427], [466, 490]];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function smoothPath(pts) {
  const n = pts.length;
  let d = `M${pts[0]}`;
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [pts[(i - 1 + n) % n], pts[i], pts[(i + 1) % n], pts[(i + 2) % n]];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1} ${c2} ${p2}`;
  }
  return `${d}Z`;
}

const OUTLINE_PATH = smoothPath(OUTLINE);
const GRAIN = Array.from({ length: 70 }, (_, i) => {
  const x = -40 + i * 18 + Math.sin(i * 1.7) * 6;
  const d = `M${x},-20 C${x + 20 * Math.sin(i)},300 ${x - 25 * Math.cos(i * 0.7)},650 ${x + 15 * Math.sin(i * 0.3)},1030`;
  return `<path d="${d}" class="grain" stroke-opacity="${(0.07 + (i % 4) * 0.03).toFixed(2)}" stroke-width="${i % 5 ? 0.6 : 1.8}"/>`;
}).join("");

const DEFS = `<defs>
  <linearGradient id="wood" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="wood-a"/><stop offset="1" class="wood-b"/></linearGradient>
  <radialGradient id="brass" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff4c2"/><stop offset=".35" stop-color="#e2b84f"/><stop offset="1" stop-color="#8a6416"/></radialGradient>
  <radialGradient id="chrome" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff"/><stop offset=".5" stop-color="#b9bcc0"/><stop offset="1" stop-color="#5d6166"/></radialGradient>
  <radialGradient id="knobcap" cx=".4" cy=".35" r=".75"><stop offset="0" stop-color="#9ea3a8"/><stop offset=".55" stop-color="#4a4e53"/><stop offset="1" stop-color="#1e2023"/></radialGradient>
  <radialGradient id="led" r=".5"><stop offset="0" stop-color="#ffd27a"/><stop offset=".4" stop-color="#ff9a1a"/><stop offset="1" stop-color="#ff9a1a" stop-opacity="0"/></radialGradient>
  <filter id="shadow" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="3" stdDeviation="3" flood-opacity=".35"/></filter>
  <clipPath id="outline"><path d="${OUTLINE_PATH}"/></clipPath>
</defs>`;

function knobArc(x, y, value, cls) {
  const R = 36, a0 = -225, a = a0 + (270 * value) / 255;
  const pt = (deg) => [x + R * Math.cos((deg * Math.PI) / 180), y + R * Math.sin((deg * Math.PI) / 180)];
  const [sx, sy] = pt(a0), [ex, ey] = pt(45), [vx, vy] = pt(a);
  let s = `<path d="M${sx},${sy} A${R},${R} 0 1 1 ${ex},${ey}" class="arc-track"/>`;
  if (value > 0) s += `<path d="M${sx},${sy} A${R},${R} 0 ${a - a0 > 180 ? 1 : 0} 1 ${vx},${vy}" class="arc ${cls}"/>`;
  return s;
}

/** Small LED-triangle glyph for `leds` = { top, middle: [l, r], bottom: [l, m, r] } (see engines.js). */
export function triangleGlyph(leds, size = 34) {
  const dot = (x, y, on) => `<circle cx="${x}" cy="${y}" r="5" class="tri-led${on ? " on" : ""}"/>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 40 36" aria-hidden="true">${dot(20, 6, leds.top)}`
    + `${dot(13, 18, leds.middle[0])}${dot(27, 18, leds.middle[1])}`
    + `${dot(6, 30, leds.bottom[0])}${dot(20, 30, leds.bottom[1])}${dot(34, 30, leds.bottom[2])}</svg>`;
}

/**
 * view = {
 *   dim: bool,                                    // before the first read
 *   dynamic: [0-127] x 4,                         // A-D as last reported by TERRA (CC 16-19)
 *   fxLed: bool,                                  // FX select LED (from the live preset's FX flag)
 *   powerLed: bool,                               // power LED: TERRA answering over MIDI
 *   notes: [{ title, note|null, degree|null, edited, selected, unknown, played }] x 12, // sensor 1..12
 *     note: the sent note's name, written on the sensor ("A♯1"); degree: relative to sensor 1 ("♭3")
 *   knobs: [{ name, value|null, edited, selected, unknown }] x 6,        // editor order (byte 26..31)
 * }
 */
export function renderBoard(view) {
  let s = `<svg viewBox="0 0 1160 1010" class="board-svg${view.dim ? " dim" : ""}" role="group" aria-label="TERRA">${DEFS}
  <path d="${OUTLINE_PATH}" class="board-shadow" transform="translate(6,14)"/>
  <path d="${OUTLINE_PATH}" fill="url(#wood)"/>
  <g clip-path="url(#outline)">${GRAIN}</g>
  <path d="${OUTLINE_PATH}" class="board-edge"/>
  <g class="parts">
  <path d="M300,290 Q330,200 400,157 Q480,110 580,102 Q690,105 760,162 Q820,210 857,300" class="knob-line"/>`;
  SMALL.forEach(([x, y, hasLed], i) => {
    s += `<circle cx="${x}" cy="${y}" r="11" fill="url(#chrome)" filter="url(#shadow)"/>`;
    if (hasLed) s += `<circle cx="${x}" cy="${y}" r="3" class="led-dot"/>`;
    if (i === FX_SELECT) {
      if (view.fxLed) s += `<circle cx="${x}" cy="${y}" r="19" fill="url(#led)" class="led fx"/>`;
      s += `<circle cx="${x}" cy="${y}" r="14" fill="transparent"><title>FX select: LED ${view.fxLed ? "on" : "off"}</title></circle>`;
    }
    if (i === POWER) {
      if (view.powerLed) s += `<circle cx="${x}" cy="${y}" r="19" fill="url(#led)" class="led power"/>`;
      s += `<circle cx="${x}" cy="${y}" r="14" fill="transparent"><title>Power: ${view.powerLed ? "connected over MIDI" : "not connected over MIDI"}</title></circle>`;
    }
  });
  // The 6-sensor LED triangle: drawn unlit, the editor can't read what TERRA shows on it.
  for (const [x, y] of LEDS) s += `<circle cx="${x}" cy="${y}" r="12" fill="url(#chrome)" filter="url(#shadow)"/>`;
  DYN.forEach(([x, y], i) => {
    const v = view.dynamic?.[i] ?? 0; // CC 16-19, 0-127
    if (v > 0) s += `<circle cx="${x}" cy="${y}" r="38" class="dyn-glow" fill-opacity="${(0.2 + (0.6 * v) / 127).toFixed(2)}"/>`;
    s += `<circle cx="${x}" cy="${y}" r="24" fill="url(#brass)" filter="url(#shadow)"/>`;
    s += `<text x="${x + 10}" y="${y + 44}" class="engraving">${"ABCD"[i]}${v > 0 ? ` ${v}` : ""}</text>`;
  });
  let tags = ""; // drawn after all sensors so a label is never covered by a neighbour
  NOTES.forEach(([x, y], i) => {
    const n = view.notes[i];
    const cls = ["sensor", n.edited && "edited", n.selected && "selected", n.unknown && "unknown", n.played && "played"]
      .filter(Boolean).join(" ");
    s += `<g class="${cls}" data-note="${i}" tabindex="${view.dim ? -1 : 0}" role="button" aria-label="${esc(n.title)}">
      <title>${esc(n.title)}</title>
      <circle cx="${x}" cy="${y}" r="40" class="halo"/>
      <circle cx="${x}" cy="${y}" r="26" fill="url(#brass)" filter="url(#shadow)"/>
      ${n.note ? `<text x="${x}" y="${y + 5}" class="note-name">${esc(n.note)}</text>`
        : `<path d="M${x - 10},${y - 4} q8,-12 18,-2 q6,8 -4,14" class="swirl"/>`}
      <circle cx="${x}" cy="${y}" r="32" class="ring"/></g>`;
    if (n.degree) { // scale degree relative to sensor 1, in a white circle at the sensor's upper left
      tags += `<g class="degree"><circle cx="${x - 24}" cy="${y - 22}" r="13"/><text x="${x - 24}" y="${y - 17}">${esc(n.degree)}</text></g>`;
    }
    const [dx, dy] = NUMBER_AT[i]; // engraved sensor number, like A-D
    tags += `<text x="${x + dx}" y="${y + dy}" class="engraving number">${i + 1}</text>`;
  });
  s += `<g class="tags">${tags}</g>`;
  KNOB_POS.forEach(([x, y], slot) => {
    const k = BOARD_KNOBS[slot] === null ? null : view.knobs[BOARD_KNOBS[slot]];
    if (!k) {
      s += `<g class="knob decor"><circle cx="${x}" cy="${y}" r="25" fill="url(#knobcap)" filter="url(#shadow)"/>
        <text x="${x}" y="${y + 62}" class="knob-label">${KNOB_SYMBOLS[slot]}</text><title>Volume: not part of a preset</title></g>`;
      return;
    }
    const cls = ["knob", k.edited && "edited", k.selected && "selected", k.unknown && "unknown"].filter(Boolean).join(" ");
    s += `<g class="${cls}" data-knob="${BOARD_KNOBS[slot]}" tabindex="${view.dim ? -1 : 0}" role="slider" aria-label="${esc(k.name)}"
      aria-valuemin="0" aria-valuemax="255"${k.value === null ? "" : ` aria-valuenow="${k.value}"`}><title>${esc(k.name)}${k.value === null ? "" : `: ${k.value}`}</title>
      <circle cx="${x}" cy="${y}" r="44" class="halo"/>`;
    if (k.value !== null) s += knobArc(x, y, k.value, k.unknown ? "unknown" : k.edited ? "edited" : "");
    s += `<circle cx="${x}" cy="${y}" r="25" fill="url(#knobcap)" filter="url(#shadow)"/>`;
    if (k.value !== null) {
      const a = ((-225 + (270 * k.value) / 255) * Math.PI) / 180;
      s += `<line x1="${x}" y1="${y}" x2="${x + 18 * Math.cos(a)}" y2="${y + 18 * Math.sin(a)}" class="pointer"/>`;
    }
    const value = k.unknown ? "?" : (k.value ?? "");
    s += `<text x="${x}" y="${y + 62}" class="knob-label">${KNOB_SYMBOLS[slot]}  ${value}</text></g>`;
  });
  s += `</g><text x="578" y="905" class="logo">TERRA</text>
  <path d="M500,930 q40,-10 60,30 q10,-30 18,0 q10,-30 20,0 q20,-40 60,-30" class="logo-roots"/></svg>`;
  return s;
}
