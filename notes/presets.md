# TERRA V1.7 presets and pots

Our own notes. EEPROM I/O addresses and the bank/slot layout are from terramod
(github.com/toonst/terramod, GPL-2.0: `symbols/terra_v1.7.toml`, `docs/eeprom-map.md`); used as facts only.
Knob names and CC numbers are from the SOMA TERRA user manual ("Knobs as MIDI controllers", control list items 13-19).

Tools: `tools/preset_probe.py` (Unicorn; `--save`, `--apply`, `HEX32`, default = per-bit sweep).

## Routines

| Address | Role | Evidence |
|---|---|---|
| 0x08038DD8 | **preset_load(mode, mode2)**: `eeprom_read(0x40 + slot*0x20, 0x2001C2AC, 0x20)`, then applies it. `mode=1` skips bytes 24-31, `mode2=1` skips bytes 0-23 | emulated; main loop calls (0,0), (1,0), (0,1) |
| 0x08038AB4 | preset_apply(buf, mode): same field decoding from a RAM buffer (SysEx path; called as (0,3) by 0x0803BC54) | emulated with `--apply`, same results for b24-31 |
| 0x08038808 | preset_save: packs globals into 0x2001C2AC, `eeprom_write(0x40 + slot*0x20, .., 0x20)`, then `eeprom_write(0, &slot, 1)` | emulated with `--save` |
| 0x080358A8 | main loop: after a load it sets **variation** and **echo** from the raw record buffer (not done by preset_load) | static, decomp lines ~90-93, ~195-201, ~241-245 |
| 0x08032BC0 | pot scan: raw ADC -> smoothed floats `knobs[0..6]` (0x2001C2EC) with preset pickup | static |
| 0x08039940 | MIDI out pump (terramod name): knobs -> CC 102..107 | static |

Byte 0 == 0xFF means empty slot: the loader blinks LEDs (GPIOD BSRR 0x58020C18) and returns without changes.
Slot index: u32 at 0x2001C3BC (bank*16 + sensor).

## Record bytes 24-31 (confirmed by emulation unless noted)

| Bits | Field | Loaded into | Confidence | Evidence |
|---|---|---|---|---|
| b24[5:0] | engine (6 bits, no clamp) | u16 0x20019B02; sets ctx+0x204 (engine changed) or 0x2001C3AC (same engine) | **confirmed** | sweep b24.0-5 -> engine 1,2,4,..,32 |
| b24[6] | echo/reverb mode flag | u32 ctx+0x200 (0x20003594) by the loader; main loop copies it to u16 **0x20019B08** | **confirmed** (load), static (copy) | sweep b24.6; 0x080358A8 |
| b24[7] | variation bit 0 | not touched by the loader; main loop: `0x20019B0A = (b24>>7) + ((b25>>2)&0x3E)` | **confirmed** (load ignores it, save writes it); main-loop part static | sweep b24.7 = no change; `--save` var=0x2B -> b24.7=1 |
| b25[2:0] | gyro sensitivity 0-7 | u16 0x20019B06; float 0x20019B14 = g^2 * 0.02 | **confirmed** | sweep b25.0-2 -> 0.02, 0.08, 0.32 |
| b25[7:3] | variation bits 5:1 | as b24[7] | **confirmed** (save); load ignores | `--save`: var 0x2B -> b25 = 0xAD |
| b26..b31 | knob i = byte/255 -> float ctx+0x1A8 + 4*i (0x2000353C..) | see knob table | **confirmed** | sweep: bit k -> 2^k/255 |

Hypothesis confirmed: variation = `(b24>>7) | ((b25>>2) & 0x3E)` (6 bits, 0-63), saved as `b24 = engine | echo<<6 | (var&1)<<7`,
`b25 = (var&0x3E)<<2 | (gyro&7)`. Correction: the loader itself does not apply variation/echo globals; the main loop does
(0x080358A8), reading the raw record left in 0x2001C2AC. Save truncates (`(u8)(knob*255)`), so a knob drifts down by
< 1/255 per save/load cycle (0.1 -> 25 -> 0.098).

Engine bits (static, 0x080358A8): synthesis dispatch uses `engine & 0x3B` (table at ctx + idx*4), and bit 2 selects
buffer length 0x2CFF vs 0x167F (double). Manual: the ENGINE triangle's top sensor is "low sample rate" (halves the DSP clock,
doubles Echo/Reverb). So **bit 2 = low-sample-rate** (high confidence), bits 0,1,3,4,5 = group (4) x algorithm (8).
Which bits are group vs algorithm and which triangle LED is which bit:

- **Static:** handler 0x080380B0 toggles bit *i* when triangle sensor *i* is
  pressed, and LED *i* shows bit *i*.
- **Device-confirmed** (owner, 2026-12-01): single LEDs read back over SysEx
  as middle-left 2, middle-right 8, bottom-left 1, bottom-middle 32,
  bottom-right 16 (top = 4).
- **Manual:** the triangle diagrams on pages 27-58 (parsed from the PDF's
  vector circles) put the group on the middle row (Polyphonic none,
  Experimental left, Bass right, Solo both) and algorithms 1-8 on the bottom
  row in binary order (left = 1, middle = 2, right = 4).
- **Hence** engine = group bits {1: 2, 2: 8} + algorithm bits {1: 1, 2: 32,
  4: 16} + 4 for low rate. `web/engines.js` holds the mapping and the
  manual's descriptions.
- **Example:** the owner's preset with engine 50 is Experimental 7, "FM
  madness controlled by the Gyroscope".

## Record bytes 0-23 (emulated, meaning partly hypothesis)

| Bytes | Loaded into | Notes |
|---|---|---|
| b0..b11 [6:0] | u16 ctx+0x264 + 2*i (12 entries) | per-sensor note (sensors 1-12; MIDI note base in 0x08039940: `note = ctx+0x264[i] + ctx+0x394[..] + 12`). **Device-confirmed** with pitch-shifter index 0 (one TERRA, 2026-12-01): stored 60 sent as note 72, and all 12 sensors (stored 34..60) logged one octave above their stored value |
| b0..b11 [7] | bit i of u16 ctx+0x1DE (and ctx+0x1E0) | index of a 0x20-byte record at EEPROM 0xC40 + idx*0x20 (16+16 signed bytes -> ctx+0x394 / ctx+0x3B4; terramod: "tail tables") |
| b12..b23 | s16 ctx+0x27C + 2*i, sign-extended | per-sensor signed value (meaning not traced) |

## Pot path (static)

1. **ADC1** (0x40022000) init 0x08044BE0 (HAL handle 0x2001BE9C): 12-bit (Resolution=8), 7 regular conversions,
   DMA circular. Rank order: **ch11, ch16, ch17, ch14, ch15, ch10, ch8**. Pins (hypothesis, from the STM32H743
   datasheet, not checked against the board): INP11=PC1, INP16=PA0, INP17=PA1, INP14=PA2, INP15=PA3, INP10=PC0, INP8=PC5.
2. 0x0803ABA6: calibration (0x0803F19C, single-ended), `HAL_ADC_Start_DMA(hadc, 0x30000004, 7)` (0x0803F7E4) into SRAM1;
   0x0803F0C8(handle 0x2404E200, 0x30000004, 0x20003A80, 14) copies the samples into DTCM `u16 raw[7]` at **0x20003A80**
   (hypothesis: a second DMA/MDMA stream; DTCM is not reachable by DMA1/2).
3. 0x08032BC0 per main-loop pass, for i in 0..6:
   `target = clamp((raw[i] - off[i]) * scale[i], 0, 1)`, off = {0,4,4,0,4,0,0}, scale = 1/4093 or 1/4088;
   `knobs[i] += (target - knobs[i]) * ctx[0x390] * k[i]`, k = {10,5,5,1,5,10,5} (FX TIME smoothed most).
   **Pickup**: after a load the main loop sets mask ctx+0x38C = 0x3F, copies preset floats ctx+0x1A8.. to ctx+0x18C..
   and raw[0..5] to ctx+0x170..; while `|raw - snapshot| < 300` (7 % of range; manual says "at least 10 %") the knob
   outputs the preset value, then the mask bit clears. If GPIOA IDR bit 8 (0x58020010) is low, knobs[0] and knobs[5]
   are forced to 0 (manual item 12: sensor that interrupts the release of both keyboards).
4. Save: `b26+i = (u8)(knobs[i]*255)` for i = 0..5 (0x08038808); knobs[6] is not saved.

## Knob mapping

| Byte | knobs[i] (0x2001C2EC+4i) / preset float | ADC1 ch | MIDI CC (0x08039940) | Knob | Confidence | Evidence |
|---|---|---|---|---|---|---|
| b26 | [0] / ctx+0x1A8 | 11 | CC103 | **note-keyboard release** `)` | high | manual CC103 = `)`; zeroed with [5] by release-interrupt (0x08032BC0) |
| b27 | [1] / ctx+0x1AC | 16 | CC104 | **SEA** `=` | high | manual CC104 = `=`; clock-sync code 0x08032314 uses knobs[1] as subdivision (manual: in sync mode `=` sets the subdivision) |
| b28 | [2] / ctx+0x1B0 | 17 | CC105 | **SUN** `*` | high (CC) | manual CC105 = `*`; used per engine |
| b29 | [3] / ctx+0x1B4 | 14 | CC106 | **FX TIME** `/` | high | manual CC106; ITCM 0x0F50: knobs[3] (and its square) feed the FX routine 0x00009E54; slowest smoothing (k=1); tap-tempo code ~0xA0B6 (ITCM) writes ctx+0x198 = pickup value of this knob |
| b30 | [4] / ctx+0x1B8 | 15 | CC107 | **FX MIX** `"` | high | manual CC107; ITCM 0x0F88: `m = knobs[4]*c`, out = dry*(1-m) + wet*m |
| b31 | [5] / ctx+0x1BC | 10 | CC102 | **parametric-keyboard release** `(` | high | manual CC102 = `(`; engine code (e.g. 0x0802090C) uses it as an exponential decay rate `e -= e*c/(1+k*x^2)`; zeroed by release-interrupt |
| - | [6] | 8 | none | probably **Volume** | medium | smoothed but no reader found by a literal-pool scan; not saved, no CC. Device: the panel has 7 knobs and the 5th from the left is Volume (owner, 2026-12-01); that ADC ch8 is that knob is not traced |

The CC table in the manual and the CC numbers in 0x08039940 (`knobs[5]`->102, `[0]`->103 .. `[4]`->107) give the mapping;
the DSP uses are independent confirmation.

## Live read of knob bytes (static)

`preset_pack_live` (0x08038964), used by Read Preset with preset 0x7F, packs bytes 26-31 from the smoothed
knob floats `knobs[]` at 0x2001C2EC (`(s32)(knobs[i] * 255.0f)`), not from the preset floats ctx+0x1A8 that
Write Sound sets. A read therefore reports what the knobs currently output after smoothing and pickup.
On one TERRA a knob written as 99 read back as 98; smoothing that never quite reaches 99/255 would explain it
(the float round trip `b * (1/255) * 255` loses no value 0-255). Not confirmed on the device.

## Needs a device test

- Turn each knob and watch CC102-107 on MIDI out: confirms byte/knob table and ADC channel order end to end.
- Save a preset with known engine/variation/gyro, dump EEPROM (SysEx/.smp) and compare with the bit layout above;
  especially which ENGINE/VARIATION triangle LED is which bit (handlers 0x080380B0 / 0x080381E0 not traced).
- What ADC1 ch8 (knobs[6]) is: Volume, a CV input, or unused.
- Pickup threshold (300 counts ~ 7 %) vs manual's 10 %.
- Whether GPIOA pin 8 is the release-interrupt sensor.
