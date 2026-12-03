# soma_terra

Tools for the SOMA Laboratory TERRA, firmware V1.7: SysEx and preset codecs
(`terra/`), reverse-engineering notes (`notes/`) and a small live-preset editor.

![The Chrome editor: the TERRA board with played sensors lit](docs/screenshots/board.png)

Not affiliated with or endorsed by SOMA Laboratory; see [Credits](#credits).
Developers: start at [Development](#development). Test reports and bugs are
welcome, code pull requests are not accepted for now: see
[Contributing](#contributing).

## Quick start for TERRA owners

**Open <https://albertsikkema.github.io/soma-terra/> in Chrome or Edge**
(desktop; Safari has no Web MIDI, Firefox is untested). Nothing to
install. *Demo* tries everything without a TERRA.

1. **Connect both directions.** The editor reads and writes with SysEx, so
   TERRA's MIDI out and MIDI in both go to a MIDI interface on your
   computer. Pick that interface's input and output in the connection card
   and allow "control MIDI devices" when Chrome asks.
2. **Back up first.** *Presets → Back up* downloads all 96 slots as a
   `.smp` file, TERRA's own full dump in the format of SOMA's preset files.
   The editor also makes one before the first change to a saved slot.
   Loading such a backup back with SOMA's USB-stick procedure has not been
   tried yet (an `.smp` built by `tools/move_presets.py` did load).
3. **Turn on TERRA's MIDI output** (TUNE + L + H, manual p. 21) to see
   played notes, A-D and knob moves on the board right away. TERRA switches
   it off at every power-up; without it the page still follows TERRA, just
   slower.

Your preset descriptions are kept in the browser, per site: descriptions
entered on a local copy don't appear on the published page. Bring them over
with *Presets → Import descriptions* and the `.descriptions.json` saved next
to each backup.

What it changes: scale and sound edits go to TERRA's live preset only (what
you hear now, gone at the next preset load). Saved slots change only via
*Save* or *Delete* in the preset list, each with a confirmation click.
Tested on firmware V1.7 (V1.6 should work: same SysEx). **Use at your own
risk**: this is a fan project, built by reverse engineering, and SOMA does
not support it.

Run it locally instead: `make run` (or `python3 -m http.server --directory
web 8000`), then open <http://localhost:8000>. `make test` runs all tests.

The published page counts visits with a self-hosted
[Umami](https://umami.is) (no cookies) and records a sample of visits
(15%) as session replays. Replays mask what you type into fields, but
show page text, including saved preset descriptions. A local copy sends
nothing.

## Live-preset editor

Reads the TERRA's live preset, lets you edit its scale and sound separately,
and sends changes to the live preset only, never to a saved slot.

> **Tested on one TERRA only (2026-12-01), which most likely runs V1.6.**
> The firmware analysis is of V1.7. The owner's TERRA lacks the only V1.7
> change in SOMA's release notes (pitch-shifter hold), so all hardware
> results below come from V1.6. They match the V1.7 analysis throughout;
> SysEx dates from V1.5. Everything not listed in the results is still
> unverified. An ACK means the TERRA accepted the request; it doesn't
> confirm what the synth sounds like.

### Run

Needs [uv](https://docs.astral.sh/uv/). The project pins Python 3.12
(`.python-version`): python-rtmidi 1.5.8 has prebuilt wheels up to 3.12, and
uv-managed Python includes Tk.

```bash
uv sync --python-preference only-managed   # once: Python 3.12 with Tk, mido, python-rtmidi, pytest
uv run python -m terra.app
```

Choose **Demo (synthetic preset)** for both MIDI in and out to try the editor
without hardware. The demo answers like the V1.7 dispatcher with a short
delay. It is not a firmware emulator.

### What it does

| Action | Message | Changes in the outgoing record |
|---|---|---|
| Read Live Preset | `06` Read Preset, bank/preset `7F/7F` | none; checks the reply, the type-2 container and its CRC |
| Apply Scale | `0B` Write Scale, `7F/7F` | note values (bytes 0-11, bits 0-6) and fine offsets (bytes 12-23) |
| Apply Sound | `09` Write Sound, `7F/7F` | the six knob bytes (26-31) |
| Restore Original | `0B` then `09`, `7F/7F` | original bytes 0-23, then original bytes 24-31 |

- **Separate states.** The first successful read is the session's *original*.
  The *device* column shows the last read or acknowledged value: a section
  shows `unknown` after a timeout or bad reply, until the next read. Unsent
  edits stay in the fields (orange `edit`).
- **No partial writes.** Every write sends a complete, CRC-checked type-2
  record built from the last device state. All bytes the action doesn't
  change are kept, including the pitch-shifter index (bit 7 of bytes 0-11),
  engine, echo, variation and gyro. Apply Sound never includes unsent scale
  edits.
- **Nothing is sent while you edit.** MIDI goes out only on a button click,
  and only one request runs at a time (2 s timeout). NAK, timeout, bad
  frame and CRC failure are reported as `FAILED`. Restore reports each part
  separately (`PARTIAL`).
- **Raw values plus the note sent.** Each sensor shows its stored raw value
  and the MIDI note the TERRA sends for it: raw + 12, checked on one TERRA.
  Names use 60 = C3, as in Ableton (raw 60 → `72 C4`). With a pitch-shifter
  index other than `0x000` the sent note shows `?`: that table isn't decoded.
  Fine offsets are raw signed bytes, not cents.
- **Knob read-back may differ slightly.** A read reports the knobs' current
  smoothed output, not the value last written (see `notes/presets.md`). A
  knob written as 99 can read back as 98.

### Why the target is always `0x7F`

In the V1.7 dispatcher (`0x0803C25C`, inline blocks `0x0803C348` / `0x0803C3C4`),
Write Sound and Write Scale **write EEPROM** when bank < 6 and preset < 16.
Only preset `0x7F` takes the live path, `preset_apply(record, 1)` for sound or
`(record, 2)` for scale, which doesn't write EEPROM. `terra/editor.py`
can only build `7F/7F` requests for these two commands.

It also refuses a record whose byte 0 is `0xFF` (sensor 1 = note 127 with
pitch-shifter bit 0): `preset_apply` treats that as an empty slot and ignores
it, but the TERRA still ACKs. See `notes/symbols.md`.

### Tests

```bash
uv run pytest                    # codecs, editor logic, demo device; UI tests need a display
```

The UI tests (`tests/test_app.py`) drive the real Tk window against the demo
device. They run on macOS, and on Linux under `Xvfb`; without a display they
are skipped.

## Chrome editor (`web/`)

The same editor as a web page that looks like the TERRA:

| Scale | Engine | Presets | Dark |
|---|---|---|---|
| ![Scale menu](docs/screenshots/scale.png) | ![Engine browser](docs/screenshots/engine.png) | ![Preset list](docs/screenshots/presets.png) | ![Dark theme](docs/screenshots/dark.png) |

Screenshots from the built-in demo device (synthetic presets), not a real TERRA.

- **Note sensors:** each brass sensor shows the note it sends (e.g. `A♯1`)
  and, in a white circle, its degree relative to sensor 1 (`1`, `♭3`, ...).
- **Editing:** click a sensor to edit its note, or drag or scroll a knob.
- **Sending:** changes go to the TERRA's live preset as you make them, see
  "Direct sending" below. It uses Web MIDI
in Chrome or Edge (not Safari) and needs no install beyond a local server:

```bash
make run      # then open http://localhost:8000 in Chrome (PORT=8001 make run for another port)
```

`localhost` counts as a secure origin, which Web MIDI requires.

- **Connecting:** the page opens with two cards, *TERRA over MIDI* and
  *Demo*. Clicking one opens the editor and reads the live preset at once.
- **MIDI card:** the first click asks Chrome for MIDI access and, separately,
  for SysEx access. The In/Out dropdowns sit in the card; picking another
  port reads again with it.
- **Remembered ports:** saved in `localStorage`, matched by ID or else by
  name, and listed without a prompt after a reload once Chrome has granted
  access.
- **Switching:** the connection pill in the header reopens the cards.
- **Reading again:** the refresh icon next to the pill reads the live preset
  again.
The same rules apply as in the Python editor: reads and writes go to the live
preset only (`7F/7F`), and one request runs at a time.

- `web/terra.js`: codecs, ported from `terra/*.py`.
- `web/session.js`: session logic, ported from `terra/editor.py`.
- `web/demo.js`: offline demo device.
- `web/midi.js`: Web MIDI transport.
- `web/board.js`: own SVG drawing of the TERRA, not SOMA's photos.
- `web/app.js`: page wiring.

Knob order on the board, left to right: ( ) = * Volume / ". The 5th knob is
Volume (owner, 2026-12-01). It isn't part of a preset, so the board shows it
greyed out. The order of the other six follows the manual and still has to be
confirmed: turn each knob on the TERRA and watch which board knob moves.

**Messages.** Requests and replies ("Sent scale to TERRA: ACK", "Read 69
presets") go to the collapsed *Activity* section, with the log. Failures
show in a red line under the board, with *Retry* while a change didn't
arrive. Clicking outside a panel closes it; the connection card closes on
its backdrop once connected.

**Direct sending.** Every change made in the editor goes straight to the
live preset (`7F/7F`): notes and fine offsets with Write Scale, knobs and
engine with Write Sound.

- **One request at a time:** edits made while a request runs go out next,
  with their latest values. A knob drag sends at the pace the TERRA answers.
- **Typing:** a typed number waits for a 0.4 s pause.
- **TERRA's own knobs:** turned on the device, they are never sent back. A
  sound write carries all six knobs, so it waits until a turned knob has
  been read back.
- **Failures:** a failed send (NAK or no reply) stays unsent, and a *Retry*
  button appears in the red alert line until it succeeds or a Read replaces the
  edits.
- *Restore original* (↺ next to ⟳ in the header) stays an explicit click:
  it sends back the scale and sound from the start of the session.

**Scale menu** (`web/scales.js`). Instead of tuning 12 sensors one by one,
click the clef icon (*Scale*, above the board at the top right) and choose:

- **Key and octave:** they default to sensor 1's current note.
- **Scale:** major, minors, modes, pentatonics, blues, whole tone, Hirajoshi,
  In, chromatic.
- **Layout:**
  - *SOMA classic*: the pattern most factory presets use, lower octave
    1 3 5 6 7, then 1 2 3 4 5 7 1 above. Harmonic minor in this layout
    reproduces 19 of the 69 presets in `TERRA_0.smp`, and matches
    learnterra.app's tables.
  - *Ascending*.
  - *Stacked thirds*: neighbouring sensors form chords.
  - *Bass + melody*: sensors 1-4 play I IV V vi; a forum request.

Every change in the form fills the 12 sensors (fine offsets 0) and sends the
scale straight away; the form stays open, so you can try keys and layouts by
ear. Opening it sends nothing, and a choice that doesn't fit (octave too
high) is shown and not sent. The last scale and layout are remembered.

**Engine browser** (`web/engines.js`). Click the *Engine* icon to browse the 32
synthesis algorithms by group (Polyphonic, Experimental, Bass, Solo).

- **Cards:** each shows its triangle combination and the manual's tagline.
  The engine on the TERRA now is marked.
- **Details:** the manual's description of the `=`/`*` knobs (and `(`/`)`
  where an algorithm redefines them), A-D, the gyroscope and polyphony.
- **Low sample rate:** the top LED, a switch in the details.
- **Sending:** clicking a card, or the low-rate switch, sends the engine at
  once, and the browser stays open to try engines by ear. Opening sends
  nothing. Only byte 24 bits 0-5 change; echo, variation and gyro stay.
- **Mapping:** the engine byte uses one bit per triangle LED. The mapping
  comes from single-LED readings on the owner's TERRA and the manual's
  diagrams (see `notes/presets.md`).
- **Action bar:** shows the engine by name.
- **Changing the engine over SysEx:** the firmware's live write applies it;
  not yet tried on hardware.

**Preset list** (*Presets* icon). Right after connecting, the page reads the 96
saved slots from the TERRA in the background, so preset loads on the device
are recognised without opening the list. It uses Read Preset with a
bank/slot address, which only reads.

- **Columns:** each used slot shows its engine and tagline, the key and scale
  recognised from its notes (sensor 1 = root), and a µ mark for microtuning
  or a pitch-shifter table.
- **Finding:** a search box and group filters narrow the list.
- **Loading:** clicking a preset loads it into the live preset with Write
  Scale + Write Sound to `7F/7F`. The saved slot is never written.
- **Variation:** not carried over. TERRA's `preset_apply` doesn't set it
  (static reading).
- **Marking:** rows whose scale and sound settings equal the live preset are
  marked.
- **Following the TERRA:** a preset loaded on the
  device (L + sensor) is recognised within about 1.5 s. Its row is marked
  and scrolled into view, and Activity says "TERRA loaded preset 3 · 2".
  The header shows "Preset 3 · 2", also with the list closed.
  Knob positions are ignored when matching, since the pots drift.
- **Reading again:** the list is read once per connection; the refresh icon
  in the panel reads it again.
- **Sensor mapping:** on the owner's TERRA, L + A loads bank 1 · slot 1
  (all compared fields equal the factory file's first record). Presumably
  A-D are slots 1-4 and 1-12 slots 5-16; not yet confirmed.
- **Hardware:** reading the slots works on the owner's TERRA (2026-12-01):
  69 of 96 used, spread over all six banks, the same count as the factory
  file `TERRA_0.smp`. Loading a preset is not yet confirmed on hardware.

**Saving and deleting** (in the preset list). *Save or delete…* switches
the list to a mode that shows all 96 slots in bank order.

- **Buttons:** empty slots show *Save here*; occupied ones *Overwrite…*
  and *Delete…*, which need a second click within 4 s.
- **Deleting:** writes an erased record (all 0xFF) with Write Preset; the
  read-back must show an empty slot.
- **What a save does:**
  1. Before the first save of a session, read the whole memory (Read Dump)
     and download it as `TERRA_BK_<date>.smp`. If that fails, nothing is
     saved.
  2. Read the live preset fresh.
  3. Write it to the slot (Write Preset).
  4. Read the slot back and require identical bytes.
- **Unsent changes:** while a change hasn't reached the TERRA (Retry
  showing), saving is refused, so you never store something other than
  what you hear.
- **Backup any time:** *Back up* downloads the whole memory. The file loads
  with L + G + H from a USB stick, like `TERRA_0.smp`.

**Descriptions** (`web/descriptions.js`). TERRA's 32-byte record has no room
for text, so the editor keeps your descriptions.

- **Editing:** ✎ edits one in place; an empty text restores the manual's
  tagline. Search finds descriptions.
- **Keyed by the preset's exact bytes:** a description follows a preset
  that moves or is copied, and is gone when the slot is overwritten.
- **Stored:** in the browser, and as `TERRA_BK_<date>.descriptions.json`
  next to every backup `.smp`. *Import descriptions* reads such a file back.
- **Hardware:** saving to a slot and Read Dump work on the owner's TERRA
  (V1.7). Two slots with the same scale and sound are both marked as
  matching the live preset.

**Live from the TERRA.** The page also listens to what the TERRA sends while
you play (`web/live.js`):

- **Turning a knob** sends CC 102-107. The firmware computes it as
  `trunc(0.1 + knob × 127)` and sends it only when the value changes (static
  reading of `midi_out_pump`). The board knob follows at once with an
  estimate within ±2. About 0.4 s after the knob stops, the page sends a
  Read (read only) and shows the exact byte. A knob turned on the TERRA
  replaces an unsent edit for that knob; other unsent edits stay.
- **TERRA's MIDI output must be on.** TERRA switches it off at every
  power-up (manual p. 21); turn it on with TUNE + L + H on TERRA (SOMA:
  "L+Y(TUNE)+H"). Without it no
  notes, A-D or knob CCs arrive, and knobs follow only through the 1.5 s
  re-read. When that re-read finds a turned knob but no MIDI came in for
  3 s, an amber line says the output looks off; the first MIDI message
  hides it. The log shows the first note received (`RX note 79 ch 1 ->
  sensor 5`) and each note that matches no sensor.
- **Touching a sensor** lights it on the board while held. The TERRA's note
  is matched to a sensor by sent note (raw + 12). That holds for any
  pitch-shifter table while no pitch-shift sensor is held: the manual
  (p. 19-20, 59) says the "nothing-pressed" state is zero in all factory
  tables. A note played while holding a pitch-shift sensor lights nothing.
  - **Tracking:** held notes are kept per channel and note, not per sensor.
  - **Retune while holding:** the TERRA computes a note-off from the current
    tuning, so after a retune it can name another note. On a channel that
    holds one note, that note-off still releases it, so no sensor hangs.
  - **CC 120/123** (all notes off) clears everything.
- **Pressing A-D** glows the pad with its pressure. The TERRA sends CC 16-19
  as `trunc(value × 127)` on change. These four values are read by every
  synthesis engine (static reading); the order A..D = CC 16..19 is an
  assumption to confirm.
- **Pitch-shift and hold sensors** send no message of their own. Only the
  notes played while holding a pitch-shift sensor change (stored + 12 + a
  16-entry offset table).
- **Following the TERRA** (always on) catches everything the TERRA sends no MIDI
  for: FX choice, engine, variation, gyro, retuning, a preset loaded on the
  device.
  - **How:** while idle and connected, the page re-reads the live preset
    every 1.5 s (read only). A field follows the TERRA unless it holds an
    unsent edit; the edit wins.
  - **Display:** engine, variation, FX flag and gyro sit in the header
    and flash when they change; changes are logged.
  - **FX flag:** byte 24 bit 6. Which value means echo and which reverb is
    not confirmed.
  - **No reply:** following stops, and Read starts it again.

```bash
cd web && node --test                    # codecs, session, board, live input, scales, engines, presets, descriptions
uv run python -m tools.make_vectors      # after changing terra/*.py: regenerate web/vectors.json
```

`web/vectors.json` holds bytes produced by the Python codecs; the JS tests
must reproduce them exactly. Opening the page with `?debug` exposes its state
as `window.terraDebug`, so a browser test can inject demo faults.

## Moving the presets to banks 2-6

`tools/move_presets.py` reads a full-memory `.smp` file and writes one with
bank 1 empty, for your own presets.

- **Input:** 96 presets plus the 24 pitch-shifter settings, as SOMA ships
  `TERRA_0.smp`, or as the TERRA saves its memory with S + G + H.
- **Slots kept:** each preset keeps its slot (its sensor), and whole banks
  move up.
- **Sparse banks:** in the factory set, banks 3 and 4 (5 presets) share
  bank 4.
- **Collisions:** a preset whose slot is taken goes to the first free slot,
  and the script prints it.
- **Checked before writing:** every preset is present once, byte for byte;
  bank 1 is empty; the pitch-shifter tables are unchanged.

```bash
uv run python -m tools.move_presets                     # firmware/TERRA_0.smp -> build/TERRA_B1.smp
uv run python -m tools.move_presets IN.smp OUT.smp
```

Loading it uses the TERRA's own USB procedure (manual p. 24-25):

1. Copy the file to the root of a FAT32 USB stick (1-32 GB). The TERRA loads
   the first file named `TERRA_**.smp`, so keep only one such file on the
   stick.
2. Insert the stick and power up the TERRA.
3. Hold L, press G. When H blinks, press H (keep L + G held). The triangle
   lights circularly while all 96 presets and the 24 pitch-shifter settings
   load.
4. Power off, remove the stick, power on.

This replaces the whole preset memory. The output contains only presets
that were in the input file, so loading `TERRA_0.smp` again undoes it.

On the owner's TERRA (2026-12-01), loading `TERRA_B1.smp` this way worked
with an older, smaller stick. A 16 GB stick, correctly formatted (MBR +
FAT32), was not recognised: the TERRA kept playing sound after power-up
instead of entering USB mode. If that happens, try another stick.

Firmware version: SOMA's release notes list one change in V1.7
(2026-03-09), a hold for the pitch shifter. Dial a combination and press
the Note Keyboard Hold (lower H). If the Hold LED lights and the
transposition stays, the TERRA runs V1.7. The owner's TERRA didn't, so it
most likely ran V1.6. The editor's protocol dates from V1.5 (SysEx), and
all hardware results so far match the V1.7 analysis.

Updating to V1.7 (2026-12-01, owner, with SOMA's L + E + H procedure and
the stock `TERRA_V1.7.smf`):

- **During the update,** all lights went dark for a while. Then it
  finished normally.
- **Presets:** all of them, including the moved layout, were still there
  afterwards.
- **Results:** everything above "Moving the presets" was tested on V1.6.
  Results from here on are on V1.7.

## Hardware smoke test

Passed on one TERRA on 2026-12-01 (steps 1-6, see Results). Before you start:

- Confirm the TERRA runs V1.7.
- Make a USB `.smp` backup of the presets.
- Connect both MIDI directions.
- Don't touch the knobs during the test: knob pickup may override sent values (unverified).

1. **Read.** Choose the TERRA's ports and click *Read Live Preset*. Expect
   `RX 06 ACK, preset container CRC OK`. On a timeout, check cabling and
   SysEx routing, then stop. Note the raw note and fine offset of one sensor,
   say sensor 1, and the FX Mix value.
2. **Raise sensor 1 by one semitone.** Raise its raw note by 1, click
   *Apply Scale*, and expect an ACK. Play sensor 1: it should sound one
   semitone higher. If you can, record the note number the TERRA sends on
   MIDI out before and after; that helps pin down the octave mapping.
3. **Verify.** Click *Read Live Preset* again. The device column should show
   the new value. This read-back is independent of the ACK.
4. **Restore.** Click *Restore Original* and expect both parts to ACK. Play
   sensor 1 to check the pitch, then read again: the values should equal the
   original.
5. **FX Mix.** Repeat steps 2-4 with FX Mix, moving it clearly (for example
   by ±100) and using *Apply Sound*. The wet/dry balance should change, and
   change back after the restore.
6. **No EEPROM write (optional).** Apply an edit, don't restore, and reload
   the same saved preset or power-cycle. The saved values should return.

Record per step: ACK/NAK/timeout, the read-back value, and what you heard.

## Results so far

| Check | Where | Result |
|---|---|---|
| SysEx packing vs `midi_rx_byte` | Unicorn emulator (earlier work) | match |
| Write Sound/Scale live vs EEPROM paths | static disassembly (`objdump`) | `7F` = live apply; slot address = EEPROM write |
| Editor logic, byte preservation, `7F/7F` target, NAK/timeout/CRC failures | `pytest` against the demo device | 131 passed |
| Tk window: enabled states, one request at a time, slider sends nothing, partial restore | real window on Xvfb, demo device | passed |
| Smoke test steps 1-6: read, sensor +1 semitone (ACK, heard, read-back), restore, FX Mix apply/restore, edit not saved after reload/power-cycle | one physical TERRA, 2026-12-01, run by the owner | **passed** |
| Note number TERRA sends vs stored raw value | one physical TERRA, pitch-shifter `0x000`, MIDI Monitor | **sent = raw + 12** (raw 60 sent as note 72; 12 sensors' names match) |
| Other knobs, knob pickup after a SysEx write, presets with a pitch-shifter index | physical TERRA | not run |
| Chrome editor: JS codecs and session vs Python | `node --test`, vectors from the Python codecs | 82 passed |
| Chrome editor in demo mode: disabled before read, knob/stepper edits send nothing, apply, invalid input blocked, NAK, partial restore, only `7F/7F` | headless Chromium (Playwright) in the VM | passed |
| Chrome editor: Web MIDI permission | headless Chromium | refusal is reported and the demo stays usable; granting needs real Chrome |
| Chrome editor on a physical TERRA (read, apply, restore) | Chrome on the Mac, owner | works (reported 2026-12-01; steps not itemised) |
| Live knob CCs and sensor notes | demo device in headless Chromium; CC formula from static reading | passed in demo; **not run on hardware** |
| No CC for FX choice, engine or variation | scan of every call to the MIDI send routines in the V1.7 image | none found (11 CC sites, all in `midi_out_pump`) |
| Follow TERRA (poll): changes followed, unsent edits kept, Apply never collides, lost reply stops polling | demo device in headless Chromium | passed in demo; **not run on hardware** |
| Reading the 96 saved slots (Read Preset with a slot address) | owner's TERRA, Chrome, 2026-12-01 | **passed**: 69 of 96 used, spread over all six banks (same count as `TERRA_0.smp`) |
| Loading a saved preset into the live preset | owner's TERRA | not confirmed yet |
| Firmware V1.7 after the update: pitch-shifter hold works | owner's TERRA, 2026-12-01 | **passed** |
| Editor on V1.7: connect, 69 presets read, bank 1 empty after the move, L + A recognised as preset 2 · 1 | owner's TERRA, Chrome, 2026-12-01 | **passed** |
| Saving the live preset to a slot (backup via Read Dump, fresh read, Write Preset, identical read-back) | owner's TERRA, V1.7, 2026-12-01 | **passed**: preset 2 · 8 saved to 1 · 1, list 69 → 70 used |

Out of scope: MIDI clock, Push integration, firmware flashing. Slot writes
happen only through *Save* and *Delete* in the Chrome editor's preset list.
SOMA's binaries stay out of the repository (`.gitignore`).

## Development

```text
terra/        Python: SOMA container, SysEx and preset codecs (sysex.py, preset.py, container.py, smp.py),
              editor logic (editor.py), demo device, Tk app (app.py)
web/          the Chrome editor, plain ES modules, no build step; terra.js and session.js port terra/*.py
  test/       node --test; vectors.json holds bytes from the Python codecs that the JS must reproduce
tests/        pytest for terra/ and tools/
tools/        preset mover, test-vector generator, firmware-analysis scripts (below)
notes/        reverse-engineering notes: preset record layout, firmware symbols and addresses
```

Setup: Node 24 and [uv](https://docs.astral.sh/uv/). `make test` runs both
suites; `make run` serves `web/`. CI (`.github/workflows/pages.yml`) runs the
web tests and publishes `web/` to GitHub Pages on every push to `main`.

- **Python first, then JS.** The codecs are defined in `terra/`; the web
  editor ports them. After changing `terra/*.py`, run
  `uv run python -m tools.make_vectors` and make the JS tests pass again.
- **Live preset only.** Edits go to `7F/7F`; slot writes exist only behind
  the preset list's confirmations (see [Why the target is always
  `0x7F`](#why-the-target-is-always-0x7f)).
- **Hardware claims** in this README say what was tested, on which firmware
  and how. Keep it that way: unconfirmed stays unconfirmed.
- **Analytics:** `web/visits.js` and `web/replay.js` are copies of the Umami
  server's scripts, loaded only on the published site. `make analytics`
  refreshes them.

### Firmware analysis

The analysis needs SOMA's own files, which are not in this repository:
download firmware V1.7 (`TERRA_V1.7.smf`) and the factory presets
(`TERRA_0.smp`) from SOMA's TERRA page (<https://somasynths.com>) and put them
in `firmware/`. Derived files go to `build/`; both folders stay out of git.

```bash
uv run python unpack.py firmware/TERRA_V1.7.smf build/app.bin                      # check the CRC, write the image
uv run --no-project --with unicorn python tools/scatterload.py build/app.bin build/ram  # RAM the startup code initialises
tools/analyze.sh                     # headless Ghidra: decompile to build/decomp/ (needs Ghidra and the SVD below)
uv run --no-project --with unicorn python tools/preset_probe.py                    # which RAM each preset bit drives
```

`analyze.sh` labels peripheral registers from ST's STM32H743 SVD file at
`build/STM32H743.svd` (or `SVD=path`), for example from
[modm-io/cmsis-svd-stm32](https://github.com/modm-io/cmsis-svd-stm32)
(`stm32h7/STM32H743.svd`). The analysis here used SVD version 1.3; whether a
newer one changes any labels is untested.

The notes refer to firmware addresses in that image; `notes/symbols.md` lists
the names used here.

## Contributing

Reports are welcome, code pull requests are not accepted for now. Most
useful are test reports from other TERRAs: firmware version, what you
tried, what happened. Use the issue forms; see
[CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

- TERRA, its firmware, its factory presets and its user manual are
  copyright SOMA Laboratory (<https://somasynths.com>). "TERRA" and "SOMA"
  are their names; this project is not affiliated with or endorsed by them.
- The engine descriptions in `web/engines.js` (shown in the engine browser
  and as demo preset descriptions) are quoted from the SOMA TERRA user
  manual, pages 27-58, with credit to SOMA Laboratory. Read the manual for
  the full text. The MIT license (`LICENSE`) covers this project's own code
  and docs, not this quoted text.
- No SOMA firmware, presets or decompiled code are in this repository:
  `firmware/` and `build/` stay local (see `.gitignore`).
- Firmware landmarks and the SysEx/MIDI-input write-up build on
  [toonst/terramod](https://github.com/toonst/terramod).
- The G-clef icon is drawn from the public-domain
  [G-clef.svg](https://commons.wikimedia.org/wiki/File:G-clef.svg) on
  Wikimedia Commons.
