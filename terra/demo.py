"""Offline stand-in for a TERRA: answers live-preset SysEx from a synthetic record.

Modelled on the V1.7 dispatcher as read statically: Read Preset (0x06) returns
the live record; Write Sound (0x09) / Write Scale (0x0B) to preset 0x7F check
the type-2 header and CRC, then apply bytes 24-31 / 0-23. A record whose byte 0
is 0xFF is ACKed but ignored, as in preset_apply. Saved slots are not modelled:
requests for them are NAKed and counted in `slot_requests`. This is not an
emulator of the firmware and proves nothing about hardware behavior.
"""

import queue
import time
from collections import deque

from terra.preset import Preset
from terra.smp import SmpKind, decode_smp, encode_smp
from terra.sysex import Command, build_reply, parse_request

LIVE = 0x7F

SYNTHETIC_PRESET = Preset(
    notes=(60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79),
    pitch_shifter=0,
    microtune=(0, 0, -12, 0, 5, 0, 0, 0, 0, 0, 0, 0),
    engine=5,
    echo=True,
    variation=12,
    gyro_sensitivity=3,
    knobs=(64, 128, 200, 90, 110, 40),
)

FAULTS = ("nak", "timeout", "bad_crc")


class DemoTerra:
    """In-memory Transport. Queue faults in `faults` to test failure paths."""

    def __init__(self, record: bytes | None = None, latency: float = 0.0):
        self.live = record or SYNTHETIC_PRESET.encode()
        self.latency = latency
        self.faults: deque[str] = deque()
        self.requests: list[bytes] = []  # every message received
        self.slot_requests = 0
        self._replies: queue.Queue[tuple[float, bytes]] = queue.Queue()

    def send(self, message: bytes) -> None:
        self.requests.append(message)
        request = parse_request(message)
        fault = self.faults.popleft() if self.faults else None
        if fault not in (None, *FAULTS):
            raise ValueError(f"unknown fault {fault!r}")
        ok, data = self._handle(request) if fault != "nak" else (False, b"")
        if fault == "timeout":
            return
        if fault == "bad_crc" and data:
            data = data[:-1] + bytes([data[-1] ^ 1])
        reply = build_reply(request.command, request.bank, request.preset, ok, data)
        self._replies.put((time.monotonic() + self.latency, reply))

    def _handle(self, request) -> tuple[bool, bytes]:
        if request.preset != LIVE:
            self.slot_requests += 1
            return False, b""
        if request.command == Command.READ_PRESET:
            return True, encode_smp(SmpKind.PRESET, self.live)
        sections = {Command.WRITE_SCALE: slice(0, 24), Command.WRITE_SOUND: slice(24, 32)}
        if request.command not in sections:
            return False, b""
        try:
            kind, record = decode_smp(request.data)
        except ValueError:
            return False, b""
        if kind != SmpKind.PRESET:
            return False, b""
        if record[0] != 0xFF:
            live = bytearray(self.live)
            live[sections[request.command]] = record[sections[request.command]]
            self.live = bytes(live)
        return True, b""

    def receive(self, timeout: float) -> bytes | None:
        try:
            due, reply = self._replies.get(timeout=timeout)
        except queue.Empty:
            return None
        wait = due - time.monotonic()
        if wait > timeout:
            time.sleep(timeout)
            return None
        time.sleep(max(wait, 0))
        return reply

    def drain(self) -> None:
        while not self._replies.empty():
            self._replies.get_nowait()

    def close(self) -> None:
        pass
