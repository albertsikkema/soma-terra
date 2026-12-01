"""Live-preset editor logic for TERRA V1.7, independent of MIDI backend and UI.

Every write goes to the live preset (preset byte 0x7F). In the V1.7 dispatcher
(blocks at 0x0803C348 / 0x0803C3C4) a bank < 6 with preset < 16 writes EEPROM
instead, so this module refuses any other target. Hardware behavior is
unverified: an ACK only means TERRA accepted the request.
"""

import time
from dataclasses import dataclass, replace
from typing import Protocol

from terra.preset import Preset
from terra.smp import SmpKind, decode_smp, encode_smp
from terra.sysex import Command, build_request, parse_reply

LIVE = 0x7F  # bank and preset: live preset, never a saved slot
DEFAULT_TIMEOUT = 2.0
SCALE_BYTES = slice(0, 24)  # notes + pitch-shifter bits, microtune
SOUND_BYTES = slice(24, 32)  # engine/echo/variation/gyro, six knobs
KNOB_NAMES = ("Note Release", "Sea", "Sun", "FX Time", "FX Mix", "Param. Release")
NOTE_NAMES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")


class TerraError(Exception):
    """A request that did not succeed."""


class Nak(TerraError):
    pass


class ReplyTimeout(TerraError):
    pass


class BadReply(TerraError):
    pass


class Transport(Protocol):
    def send(self, message: bytes) -> None: ...

    def receive(self, timeout: float) -> bytes | None:
        """Return one complete SysEx message (F0..F7), or None on timeout."""

    def drain(self) -> None:
        """Drop anything already received."""

    def close(self) -> None: ...


# Checked on one TERRA (2026-12-01), pitch-shifter index 0: stored 60 is sent as MIDI note 72,
# and all 12 sensors are shifted by the same octave. Matches `+ 12` in midi_out_pump (0x08039940).
SENT_NOTE_OFFSET = 12


def sent_note(stored_note: int, pitch_shifter: int) -> int | None:
    """MIDI note TERRA sends for a stored value; None where that isn't known.

    A non-zero pitch-shifter index adds a per-sensor table offset that isn't decoded yet.
    """
    note = stored_note + SENT_NOTE_OFFSET
    return note if pitch_shifter == 0 and note <= 127 else None


def note_label(stored_note: int, pitch_shifter: int) -> str:
    """Sent note number and name, middle C (60) = C3 as in Ableton; '?' if unknown."""
    note = sent_note(stored_note, pitch_shifter)
    if note is None:
        return "?"
    return f"{note} {NOTE_NAMES[note % 12]}{note // 12 - 2}"


def read_request() -> bytes:
    return build_request(Command.READ_PRESET, LIVE, LIVE)


def write_request(command: Command, record: bytes) -> bytes:
    if command not in (Command.WRITE_SCALE, Command.WRITE_SOUND):
        raise ValueError(f"editor only sends Write Scale or Write Sound, not {command!r}")
    Preset.decode(record).encode()  # validates length and fields
    if record[0] == 0xFF:
        # preset_apply treats byte 0 == 0xFF as an empty slot: it ignores the record but TERRA still ACKs.
        raise ValueError("sensor 1 note 127 with pitch-shifter bit 0 encodes as 0xFF, which TERRA ignores")
    return build_request(command, LIVE, LIVE, encode_smp(SmpKind.PRESET, record))


def with_scale(base: bytes, notes: tuple[int, ...], microtune: tuple[int, ...]) -> bytes:
    """Return `base` with only the note values and fine offsets replaced; pitch-shifter bits stay."""
    return replace(Preset.decode(base), notes=tuple(notes), microtune=tuple(microtune)).encode()


def with_sound(base: bytes, knobs: tuple[int, ...]) -> bytes:
    """Return `base` with only the six knob bytes replaced."""
    return replace(Preset.decode(base), knobs=tuple(knobs)).encode()


def check_reply(message: bytes, command: Command):
    """Parse a reply and fail unless it is a matching ACK for the live target."""
    try:
        reply = parse_reply(message)
    except ValueError as e:
        raise BadReply(f"malformed reply: {e}") from e
    if reply.command != command or (reply.bank, reply.preset) != (LIVE, LIVE):
        raise BadReply(f"unexpected reply {reply.command:#04x} {reply.bank:#04x}/{reply.preset:#04x}")
    if not reply.ok:
        raise Nak(f"TERRA rejected {command.name} (NAK)")
    return reply


def record_from_reply(data: bytes) -> bytes:
    try:
        kind, record = decode_smp(data)
    except ValueError as e:
        raise BadReply(f"invalid preset container: {e}") from e
    if kind != SmpKind.PRESET:
        raise BadReply(f"expected a preset container, got {kind.name}")
    return record


@dataclass
class RestoreResult:
    part: str
    error: Exception | None

    @property
    def ok(self) -> bool:
        return self.error is None


class Session:
    """Original snapshot, last known device state and requests, one at a time.

    `original` is the first successful read. `device` is the last read or
    ACKed record; a section in `unknown` timed out or got a bad reply, so its
    device value may or may not have changed. Unsent edits live in the caller.
    """

    def __init__(self, transport: Transport, timeout: float = DEFAULT_TIMEOUT):
        self.transport = transport
        self.timeout = timeout
        self.original: bytes | None = None
        self.device: bytes | None = None
        self.unknown: set[str] = set()

    def _request(self, message: bytes, command: Command):
        self.transport.drain()
        self.transport.send(message)
        deadline = time.monotonic() + self.timeout
        while (left := deadline - time.monotonic()) > 0:
            reply = self.transport.receive(left)
            if reply is None:
                break
            if len(reply) > 5 and reply[5] == command and reply[:5] == message[:5]:
                return check_reply(reply, command)
        raise ReplyTimeout(f"no reply to {command.name} within {self.timeout:g} s")

    def read(self) -> bytes:
        reply = self._request(read_request(), Command.READ_PRESET)
        record = record_from_reply(reply.data)
        if self.original is None:
            self.original = record
        self.device = record
        self.unknown.clear()
        return record

    def _write(self, part: str, command: Command, record: bytes) -> None:
        message = write_request(command, record)
        try:
            self._request(message, command)
        except (ReplyTimeout, BadReply):
            self.unknown.add(part)  # TERRA may have applied it
            raise
        sliced = SCALE_BYTES if part == "scale" else SOUND_BYTES
        device = bytearray(self.device)
        device[sliced] = record[sliced]
        self.device = bytes(device)
        self.unknown.discard(part)

    def _require_read(self) -> bytes:
        if self.device is None:
            raise RuntimeError("read the live preset first")
        return self.device

    def apply_scale(self, notes: tuple[int, ...], microtune: tuple[int, ...]) -> None:
        self._write("scale", Command.WRITE_SCALE, with_scale(self._require_read(), notes, microtune))

    def apply_sound(self, knobs: tuple[int, ...]) -> None:
        self._write("sound", Command.WRITE_SOUND, with_sound(self._require_read(), knobs))

    def restore(self) -> list[RestoreResult]:
        """Send the original scale and sound bytes; report each part separately."""
        self._require_read()
        results = []
        for part, command, sliced in (("scale", Command.WRITE_SCALE, SCALE_BYTES),
                                      ("sound", Command.WRITE_SOUND, SOUND_BYTES)):
            record = bytearray(self.device)
            record[sliced] = self.original[sliced]
            try:
                self._write(part, command, bytes(record))
                results.append(RestoreResult(part, None))
            except (TerraError, ValueError) as e:
                results.append(RestoreResult(part, e))
        return results

