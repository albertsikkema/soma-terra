"""Real MIDI ports via mido + python-rtmidi (imported lazily, so tests and demo mode run without them)."""

import queue


def port_names() -> tuple[list[str], list[str]]:
    """Input and output port names; empty lists if mido/rtmidi aren't available."""
    try:
        import mido
    except ImportError:
        return [], []
    return mido.get_input_names(), mido.get_output_names()


class MidoTransport:
    """Sends and receives complete SysEx messages (F0..F7) on a port pair."""

    def __init__(self, input_name: str, output_name: str):
        import mido

        self._mido = mido
        self._received: queue.Queue[bytes] = queue.Queue()
        self._out = mido.open_output(output_name)
        try:
            self._in = mido.open_input(input_name, callback=self._on_message)
        except Exception:
            self._out.close()
            raise

    def _on_message(self, message) -> None:
        if message.type == "sysex":
            self._received.put(bytes(message.bytes()))

    def send(self, message: bytes) -> None:
        if message[0] != 0xF0 or message[-1] != 0xF7:
            raise ValueError("not a complete SysEx message")
        self._out.send(self._mido.Message("sysex", data=message[1:-1]))

    def receive(self, timeout: float) -> bytes | None:
        try:
            return self._received.get(timeout=timeout)
        except queue.Empty:
            return None

    def drain(self) -> None:
        while not self._received.empty():
            self._received.get_nowait()

    def close(self) -> None:
        self._in.close()
        self._out.close()
