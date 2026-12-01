# TERRA V1.7 firmware symbols

Stock `TERRA_V1.7.smf`, SHA-256 `70db296e2db1f553f8378db35eb14aebccc3810a83065b058f47a6f45a8a3572`. The 236,116-byte payload matches local `build/app.bin` at `0x08020000`. These are descriptive names, not original symbols. Function entries are even runtime addresses (Thumb bit cleared) checked against `build/decomp/functions.tsv`; roles come from the local firmware, its vectors and call sites, and the emulation in [preset notes](presets.md).

Credit: [toonst/terramod](https://github.com/toonst/terramod/tree/271e88a) (`symbols/terra_v1.7.toml`, `docs/midi-sysex.md`, `docs/eeprom-map.md`), supplied the startup, audio, MIDI and EEPROM landmarks. The function table uses the current local export, which includes the MIDI RX handler absent from terramod's earlier Ghidra export.

## Functions

| Address | Name | Evidence / role |
|---|---|---|
| 0x08051CC4 | reset_handler | Reset vector points here; calls system init, then branches to the runtime startup stub. |
| 0x08051974 | system_init | Initializes FPU, RCC and flash; initially sets VTOR to `0x08000000`. |
| 0x08051C60 | runtime_entry | Conditionally scatter-loads, then calls the application entry. |
| 0x08051B8C | scatterload | Walks the startup region table; local emulation recovers the ITCM image. |
| 0x0803E878 | app_main | Sets application VTOR and MPU/cache state, initializes peripherals, enters the superloop. |
| 0x080358A8 | app_main_loop | Polls sensors, handles presets and dispatches MIDI/SysEx work. |
| 0x0805161E | tim3_irq_handler | Vector 45; branches through the flash veneer at `0x080515E4` to the ITCM audio ISR. |
| 0x00009730 | audio_isr | Scatter-loaded ITCM. Updates TIM3 timing and writes stereo samples to the TX DMA buffer at `0x30000074`. |
| 0x08044E64 | i2s1_init | Configures SPI1/I2S1 master TX with MCLK and a 44.1 kHz setting. |
| 0x08045436 | i2s_transmit_dma_start | Starts TX DMA into I2S TXDR; the application passes a two-word stereo buffer. |
| 0x08041830 | midi_uart_init | Configures USART1 at 31,250 baud. |
| 0x08051608 | dma1_stream3_irq_handler | Vector 30; clears the DMA completion flag and calls the MIDI byte handler. |
| 0x0803C478 | midi_rx_byte | Consumes the single-byte USART1 DMA buffer; assembles SysEx words and handles ordinary MIDI input. |
| 0x08039940 | midi_out_pump | Polls USART1 TX ready, drains the MIDI queue and generates voice events and knob CCs. |
| 0x0803A1A8 | midi_enqueue_note | Enqueues Note On; velocity zero represents Note Off. |
| 0x0803A21C | midi_enqueue_cc | Enqueues a Control Change. |
| 0x0803A298 | midi_enqueue_poly_pressure | Enqueues polyphonic key pressure. |
| 0x0803A30C | midi_enqueue_all_off | Enqueues All Sound Off, Reset All Controllers and All Notes Off. |
| 0x0803A3A8 | midi_enqueue_pitch_bend | Enqueues 14-bit pitch bend. |
| 0x0803A42C | midi_enqueue_channel_pressure | Enqueues channel pressure. |
| 0x080398BE | sysex_tx_pump | Polls USART1 TX ready, emits framing and reply bytes, then clears the SysEx state. |
| 0x0803C25C | sysex_dispatch | Checks the `7E TER` prefix and repeated command; jump table handles commands `0x00`–`0x0B`. |
| 0x0803BD48 | sysex_read_full_dump | Commands `0x00` and `0x02`: computes the CRC and packs a header plus EEPROM `0x40`–`0xFFF`. |
| 0x0803BBE4 | sysex_write_full_dump | Command `0x01`: checks header and CRC, then writes EEPROM `0x40`–`0xFFF`. |
| 0x0803BCD6 | sysex_write_pitch_tables | Command `0x03`: validates the received container and writes only the EEPROM tail starting at `0xC40`. |
| 0x0803BF14 | sysex_read_pitch_table | Command `0x04`: returns one 32-byte pitch-table record with a container header. |
| 0x0803BC54 | sysex_write_pitch_table | Command `0x05`: checks and writes one pitch-table record, then reapplies tuning state. |
| 0x0803C0B0 | sysex_read_preset | Commands `0x06`, `0x08`, `0x0A` share this reader; packages one EEPROM or live preset record. |
| 0x080445F8 | container_write_header | Writes the 16-byte header with `SOMA`, supplied metadata, `TERR` at the observed call sites, and the payload CRC. |
| 0x08044610 | container_check_header | Checks `SOMA` and the supplied type byte and product tag; caller may omit the latter two checks. |
| 0x0804463C | container_check_crc | Compares the stored CRC at header offset `0x0C` with a caller-computed value. |
| 0x08044344 | crc_accumulate | Feeds data into the hardware CRC without resetting it; used across successive EEPROM blocks in a full dump. |
| 0x080443BA | crc_calculate | Resets the hardware CRC, then feeds data and returns the result. |
| 0x0803AE58 | eeprom_read | Wraps an I2C memory read using 16-bit offsets at device address `0x50` (7-bit). |
| 0x0803AE78 | eeprom_write | Toggles write protection around the I2C memory write and waits for device readiness. |
| 0x08038808 | preset_save | Emulated: writes the packed 32-byte record and saves the last-used slot index at EEPROM offset zero. |
| 0x08038964 | preset_pack_live | Fills a RAM record from current settings for the live SysEx read. |
| 0x08038AB4 | preset_apply | Applies preset fields from RAM; used in SysEx write paths. |
| 0x08038DD8 | preset_load | Reads the slot from EEPROM and applies fields according to the load mode; the superloop also uses the retained record. |
| 0x08032BC0 | scan_knobs | Scales and smooths seven ADC values and implements pickup after a preset change. |

## Data, internal labels and hypotheses — do not auto-apply

- `0x08020000`: vector table. Initial SP `0x2001CD58`; raw reset pointer `0x08051CC5`.
- `0x08051CA8`: reset's runtime startup target (raw pointer `0x08051CA9`), not a function entry in the current export. The write-preset handlers for commands `0x07`, `0x09`, `0x0B` are internal dispatch blocks at `0x0803C2C2`, `0x0803C348`, `0x0803C3C4`, not separate functions.
- `0x30000000`: one-byte MIDI RX DMA buffer. `0x20019BB4`: SysEx state and shared message buffer; `0x2001C398`: ordinary MIDI RX running-status state.
- `0x2001C2AC`: preset record scratch buffer; `0x2001C3BC`: slot index; `0x2001C2EC`: smoothed knob floats. ADC channel 8 feeds knob index 6, but its physical control is unconfirmed.
- External EEPROM offsets (not CPU addresses): preset records `0x40`–`0xC3F` (96 × 32 bytes); tail tables `0xC40`–`0xFFF`. The full-dump container covers both ranges, not the config block below `0x40`.

The container rows describe application-side SysEx helpers. They do not identify the USB updater or its validation code; the bootloader is outside this image.

## SysEx container notes

The 16-byte header is `SOMA`, a type byte and three reserved bytes, `TERR`, and a little-endian STM32 CRC of the payload. The readers emit type 2 for a 32-byte preset, type 3 for a 4032-byte full dump, and type 4 for a 32-byte pitch-shifter record. Write Sound and Write Scale still use a full type-2 record on the wire; the dispatcher applies only the requested fields.

The transmitters load each container word little-endian and then send its bits high-first in groups of 4+7+7+7+7. For example, `SOMA` becomes `04 0A 35 1E 53`. In Unicorn, `midi_rx_byte` reconstructed all 4048 bytes of the stock `.smp` from an encoded request and entered the ready state. This checks byte order and framing, not dispatch, EEPROM writes, or hardware behavior.

Write handlers, read statically from the disassembly (`objdump -M force-thumb`, not emulated). Commands `0x07`, `0x09` and `0x0B` first check the type-2 header and CRC over `(length - 16) / 4` words. With bank < 6 and preset < 16 they write EEPROM: the full record, bytes 24-31 (`0x58 + slot*0x20`), or bytes 0-23. Preset `0x7F` with any bank instead calls `preset_apply(record, mode)` with mode 0, 1 (sound: engine, echo flag, gyro, knobs; not variation) or 2 (scale: notes, pitch-shifter index, microtune). Any other address gets a NAK. `preset_apply` returns early when record byte 0 is `0xFF`, yet the dispatcher still ACKs. Read Preset (`0x06`) with preset `0x7F` packs the live record. The reply echoes command, bank and preset, and the ACK byte is 1 when the handler state is 5 (failure).

For host-side use, `terra.smp.decode_smp` validates an unpacked SysEx payload or a local `.smp` file. `terra.smp.encode_smp` wraps raw records before passing them to `terra.sysex.build_request`. Neither function sends MIDI.

## MIDI input (V1.7)

What `midi_rx_byte` (`0x0803C478`) does with incoming MIDI, checked against terramod `docs/midi-sysex.md` (271e88a) and SOMA's forum posts (2023-11-20, 2024-07-07):

- **SysEx** commands `0x00`-`0x0B` only (dumps, pitch tables, read/write preset, sound, scale). None sets the MIDI output mode.
- **MIDI clock / CV clock** on the same input: LFO and arpeggiator sync; the `=` knob sets the subdivision (manual).
- **Tune a sensor from a keyboard**: hold TUNE + the sensor and press a key, any channel (flag `0x2001C3B8`, note to `0x20003378`).
- **OmniChord** (V1.4+): while in the MIDI menu (TUNE + L + H), the ECHO sensor toggles it (flag `0x2000366C` = struct `0x20003394` + `0x2D8`, flipped on release of `GPIOD` IDR bit 15; `GPIOC` pin 14 set/reset with it, probably the ECHO LED). When on, note on/off on TERRA's MIDI channel (`0x20003582` = struct + `0x1EE`) assign `note - 12` to sensors 1..N in the order received (`u16[12]` at `0x200035F8`, count `0x2001C3FC`, max 12); since V1.41 ringing voices keep their pitch until retriggered.
- **MIDI output mode** lives in struct + `0x1E8` bits `0x0C`, set from the TUNE + L + H menu. The menu saves only `0x1E8 & 0x33` (channel bits) via `FUN_0803AE78(0x38, ...)`, below the SysEx dump range `0x40`-`0xFFF`, so the mode is never stored and no MIDI message sets it.
