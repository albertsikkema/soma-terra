"""Tk editor for the TERRA V1.7 live preset.  Run: uv run python -m terra.app

Edits stay local until Apply; nothing is sent while a slider moves. One request
runs at a time on a worker thread. Only the README smoke test has passed on hardware.
"""

import queue
import threading
import time
import tkinter as tk
from tkinter import ttk

from terra.demo import DemoTerra
from terra.editor import KNOB_NAMES, Session, TerraError, note_label
from terra.midi import MidoTransport, port_names
from terra.preset import KNOB_COUNT, SENSOR_COUNT, Preset

DEMO = "Demo (synthetic preset)"
DEMO_LATENCY = 0.3  # seconds, so the busy state is visible
WARNING = ("Tested on one TERRA with the README smoke test only; other behavior is unverified. All writes target "
           "the live preset (0x7F), never a saved slot. An ACK means TERRA accepted the request, not that it "
           "sounds as intended.")
ACK_NOTE = "TERRA accepted the request; the sound itself is not independently confirmed"


def _int(var: tk.Variable, low: int, high: int, what: str) -> int:
    try:
        value = int(var.get())
    except (tk.TclError, ValueError):
        raise ValueError(f"{what}: not a whole number") from None
    if not low <= value <= high:
        raise ValueError(f"{what}: {value} outside {low}..{high}")
    return value


class App:
    def __init__(self, root: tk.Tk):
        self.root = root
        self.session: Session | None = None
        self.ports: tuple[str, str] | None = None
        self.busy = False
        self.results: queue.Queue = queue.Queue()
        root.title("TERRA Live Editor — firmware V1.7")
        root.protocol("WM_DELETE_WINDOW", self._quit)
        self._build_top()
        body = ttk.Frame(root, padding=(10, 0))
        body.pack(fill="both", expand=True)
        self._build_scale(body)
        self._build_sound(body)
        self._build_bottom()
        self._rescan()
        self._refresh()
        root.after(50, self._poll)

    # ---- layout ----------------------------------------------------------------

    def _build_top(self) -> None:
        top = ttk.Frame(self.root, padding=10)
        top.pack(fill="x")
        row = ttk.Frame(top)
        row.pack(fill="x")
        self.in_var, self.out_var = tk.StringVar(value=DEMO), tk.StringVar(value=DEMO)
        ttk.Label(row, text="MIDI in").pack(side="left")
        self.in_box = ttk.Combobox(row, textvariable=self.in_var, state="readonly", width=26)
        self.in_box.pack(side="left", padx=4)
        ttk.Label(row, text="out").pack(side="left")
        self.out_box = ttk.Combobox(row, textvariable=self.out_var, state="readonly", width=26)
        self.out_box.pack(side="left", padx=4)
        for box in (self.in_box, self.out_box):
            box.bind("<<ComboboxSelected>>", lambda _e: self._ports_changed())
        self.rescan_btn = ttk.Button(row, text="Rescan", command=self._rescan)
        self.rescan_btn.pack(side="left", padx=4)

        actions = ttk.Frame(top)
        actions.pack(fill="x", pady=(8, 0))
        self.read_btn = ttk.Button(actions, text="Read Live Preset", command=self._read)
        self.scale_btn = ttk.Button(actions, text="Apply Scale", command=self._apply_scale)
        self.sound_btn = ttk.Button(actions, text="Apply Sound", command=self._apply_sound)
        self.restore_btn = ttk.Button(actions, text="Restore Original", command=self._restore)
        for btn in (self.read_btn, self.scale_btn, self.sound_btn):
            btn.pack(side="left", padx=(0, 6))
        self.restore_btn.pack(side="right")
        tk.Label(top, text=WARNING, bg="#fff4cc", fg="#333", wraplength=820, justify="left",
                 padx=6, pady=4, relief="solid", bd=1).pack(fill="x", pady=(8, 0))

    def _build_scale(self, parent) -> None:
        box = ttk.LabelFrame(parent, text="Scale", padding=8)
        box.pack(side="left", fill="both", expand=True, padx=(0, 6), pady=(0, 8))
        for col, title in enumerate(("#", "Note (raw)", "Sends*", "Fine (raw)", "Device", "Original", "")):
            ttk.Label(box, text=title, foreground="#555").grid(row=0, column=col, sticky="w", padx=3)
        self.note_vars = [tk.StringVar() for _ in range(SENSOR_COUNT)]
        self.fine_vars = [tk.StringVar() for _ in range(SENSOR_COUNT)]
        self.scale_inputs, self.scale_labels = [], []
        for i in range(SENSOR_COUNT):
            r = i + 1
            ttk.Label(box, text=str(i + 1), foreground="#666").grid(row=r, column=0, sticky="e", padx=3)
            note = ttk.Spinbox(box, from_=0, to=127, width=5, textvariable=self.note_vars[i])
            fine = ttk.Spinbox(box, from_=-128, to=127, width=5, textvariable=self.fine_vars[i])
            note.grid(row=r, column=1, padx=3, pady=1)
            fine.grid(row=r, column=3, padx=3, pady=1)
            labels = [ttk.Label(box, width=w, font=f, foreground=c) for w, f, c in
                      ((7, "TkFixedFont", ""), (9, "", "#777"), (9, "", "#777"), (5, "", "#b06d00"))]
            for label, col in zip(labels, (2, 4, 5, 6)):
                label.grid(row=r, column=col, sticky="w", padx=3)
            self.scale_inputs += [note, fine]
            self.scale_labels.append(labels)
        self.pitch_label = ttk.Label(box)
        self.pitch_label.grid(row=14, column=0, columnspan=7, sticky="w", pady=(8, 0))
        ttk.Label(box, foreground="#777", wraplength=360, justify="left",
                  text="* MIDI note TERRA sends = raw + 12 (checked on one TERRA). Names: 60 = C3, as in "
                       "Ableton. '?' with a pitch-shifter index other than 0x000. Fine = raw signed "
                       "offset, not cents.").grid(row=15, column=0, columnspan=7, sticky="w")

    def _build_sound(self, parent) -> None:
        box = ttk.LabelFrame(parent, text="Sound", padding=8)
        box.pack(side="left", fill="both", expand=True, pady=(0, 8))
        box.columnconfigure(1, weight=1)
        self.knob_vars = [tk.IntVar() for _ in range(KNOB_COUNT)]
        self.sound_inputs, self.knob_labels = [], []
        for i, name in enumerate(KNOB_NAMES):
            r = 2 * i
            name_label = ttk.Label(box, text=name, width=15)
            name_label.grid(row=r, column=0, sticky="w")
            # tk.Scale only updates the variable; nothing is sent until Apply Sound.
            slider = tk.Scale(box, from_=0, to=255, orient="horizontal", showvalue=False,
                              variable=self.knob_vars[i], length=200, highlightthickness=0)
            slider.grid(row=r, column=1, sticky="ew", padx=6)
            spin = ttk.Spinbox(box, from_=0, to=255, width=5, textvariable=self.knob_vars[i])
            spin.grid(row=r, column=2)
            sub = ttk.Label(box, foreground="#777")
            sub.grid(row=r + 1, column=1, columnspan=2, sticky="w", padx=6, pady=(0, 4))
            self.sound_inputs += [slider, spin]
            self.knob_labels.append((name_label, sub))
        self.preserved_label = ttk.Label(box, wraplength=330, justify="left")
        self.preserved_label.grid(row=13, column=0, columnspan=3, sticky="w", pady=(8, 0))

    def _build_bottom(self) -> None:
        self.log_text = tk.Text(self.root, height=5, font="TkFixedFont", state="disabled", relief="solid", bd=1)
        self.log_text.pack(fill="x", padx=10, pady=(0, 6))
        bar = ttk.Frame(self.root, padding=(10, 4))
        bar.pack(fill="x")
        self.status = ttk.Label(bar, text="Not read yet. Read the live preset to enable editing.",
                                wraplength=640, justify="left")
        self.status.pack(side="left", fill="x", expand=True)
        self.unsent = ttk.Label(bar, foreground="#555")
        self.unsent.pack(side="right", anchor="n")
        for var in (*self.note_vars, *self.fine_vars, *self.knob_vars):
            var.trace_add("write", lambda *_: self._refresh())

    # ---- ports -------------------------------------------------------------------

    def _rescan(self) -> None:
        try:
            inputs, outputs = port_names()
        except Exception as e:  # noqa: BLE001 - rtmidi raises its own types when no MIDI system exists
            inputs, outputs = [], []
            self.log(f"MIDI unavailable ({e}); demo only")
        self.in_box["values"] = [DEMO, *inputs]
        self.out_box["values"] = [DEMO, *outputs]
        if not inputs and not outputs:
            self.log("no MIDI ports found; demo only")

    def _ports_changed(self) -> None:
        if self.ports != (self.in_var.get(), self.out_var.get()) and self.session:
            self.session.transport.close()
            self.session, self.ports = None, None
            self.log("ports changed: session reset, read again")
            self._set_status("Ports changed. Read the live preset again.")
            self._refresh()

    def _ensure_session(self) -> Session:
        ports = (self.in_var.get(), self.out_var.get())
        if self.session and self.ports == ports:
            return self.session
        if (DEMO in ports) and ports != (DEMO, DEMO):
            raise ValueError("choose Demo for both in and out, or two real ports")
        transport = DemoTerra(latency=DEMO_LATENCY) if ports == (DEMO, DEMO) else MidoTransport(*ports)
        self.session, self.ports = Session(transport), ports
        self.log(f"opened {ports[0]} / {ports[1]}")
        return self.session

    # ---- actions -----------------------------------------------------------------

    def _run(self, title: str, work, done) -> None:
        """Run `work` on a worker thread; `done(result, error)` runs on the Tk thread."""
        if self.busy:
            return
        self.busy = True
        self._set_status(f"{title}: waiting for TERRA…")
        self._refresh()

        def target():
            try:
                self.results.put((done, work(), None))
            except Exception as e:  # noqa: BLE001 - handed to the UI thread and shown, never swallowed
                self.results.put((done, None, e))

        threading.Thread(target=target, daemon=True).start()

    def _poll(self) -> None:
        while not self.results.empty():
            done, result, error = self.results.get_nowait()
            self.busy = False
            done(result, error)
            self._refresh()
        self.root.after(50, self._poll)

    def _start(self, title: str, sent: str, work, done) -> None:
        try:
            self._ensure_session()
        except Exception as e:  # noqa: BLE001 - port open errors have no common type; shown to the user
            self._fail(title, e)
            return
        self.log(f"TX {sent}")
        self._run(title, work, done)

    def _read(self) -> None:
        self._start("Read Live Preset", "06 Read Preset 7F/7F", lambda: self.session.read(), self._read_done)

    def _read_done(self, record, error) -> None:
        if error:
            return self._fail("Read Live Preset", error)
        dirty = self._dirty_counts() if self._has_values() else (0, 0)
        self._load_scale(record)
        self._load_sound(record)
        first = record == self.session.original
        self.log(f"RX 06 ACK, preset container CRC OK{' (session original)' if first else ''}")
        if any(dirty):
            self.log(f"read replaced {sum(dirty)} unsent edit(s)")
        self._set_status("Read Live Preset: reply and CRC OK." + (" Kept as session original." if first else ""))

    def _apply_scale(self) -> None:
        try:
            notes = tuple(_int(v, 0, 127, f"sensor {i + 1} note") for i, v in enumerate(self.note_vars))
            fine = tuple(_int(v, -128, 127, f"sensor {i + 1} fine") for i, v in enumerate(self.fine_vars))
        except ValueError as e:
            return self._fail("Apply Scale", e)
        self._start("Apply Scale", "0B Write Scale 7F/7F", lambda: self.session.apply_scale(notes, fine),
                    lambda _r, e: self._write_done("Apply Scale", "0B", e))

    def _apply_sound(self) -> None:
        try:
            knobs = tuple(_int(v, 0, 255, KNOB_NAMES[i]) for i, v in enumerate(self.knob_vars))
        except ValueError as e:
            return self._fail("Apply Sound", e)
        self._start("Apply Sound", "09 Write Sound 7F/7F", lambda: self.session.apply_sound(knobs),
                    lambda _r, e: self._write_done("Apply Sound", "09", e))

    def _write_done(self, title: str, code: str, error) -> None:
        if error:
            return self._fail(title, error)
        self.log(f"RX {code} ACK")
        self._set_status(f"{title}: ACK. {ACK_NOTE}.")

    def _restore(self) -> None:
        self._start("Restore Original", "0B Write Scale, then 09 Write Sound 7F/7F (original)",
                    lambda: self.session.restore(), self._restore_done)

    def _restore_done(self, results, error) -> None:
        if error:
            return self._fail("Restore Original", error)
        original = self.session.original
        for r in results:
            self.log(f"RX {r.part}: ACK" if r.ok else f"FAILED {r.part}: {r.error}")
            if r.ok:
                (self._load_scale if r.part == "scale" else self._load_sound)(original)
        if all(r.ok for r in results):
            self._set_status(f"Restore Original: scale and sound ACKed. {ACK_NOTE}.")
        else:
            parts = ", ".join(f"{r.part} {'restored (ACK)' if r.ok else 'NOT restored: ' + str(r.error)}"
                              for r in results)
            self._set_status(f"Restore Original PARTIAL: {parts}. Retry, or Read.", error=True)

    def _fail(self, title: str, error: Exception) -> None:
        kind = "" if isinstance(error, TerraError) else f"{type(error).__name__}: "
        self.log(f"FAILED {title}: {kind}{error}")
        self._set_status(f"{title} FAILED: {kind}{error}", error=True)

    # ---- state → widgets ---------------------------------------------------------

    def _load_scale(self, record: bytes) -> None:
        preset = Preset.decode(record)
        for var, value in zip((*self.note_vars, *self.fine_vars), (*preset.notes, *preset.microtune)):
            var.set(str(value))

    def _load_sound(self, record: bytes) -> None:
        for var, value in zip(self.knob_vars, Preset.decode(record).knobs):
            var.set(value)

    def _has_values(self) -> bool:
        return bool(self.note_vars[0].get())

    def _edit_or_none(self, var, low, high):
        try:
            return _int(var, low, high, "")
        except ValueError:
            return None

    def _dirty_counts(self) -> tuple[int, int]:
        if not self.session or not self.session.device:
            return 0, 0
        device = Preset.decode(self.session.device)
        scale = sum(self._edit_or_none(n, 0, 127) != device.notes[i] or
                    self._edit_or_none(f, -128, 127) != device.microtune[i]
                    for i, (n, f) in enumerate(zip(self.note_vars, self.fine_vars)))
        sound = sum(self._edit_or_none(v, 0, 255) != device.knobs[i] for i, v in enumerate(self.knob_vars))
        return scale, sound

    def _refresh(self) -> None:
        session = self.session
        loaded = bool(session and session.device)
        idle = not self.busy
        for btn, enabled in ((self.read_btn, idle), (self.scale_btn, idle and loaded),
                             (self.sound_btn, idle and loaded), (self.restore_btn, idle and loaded),
                             (self.rescan_btn, idle)):
            btn.state(["!disabled"] if enabled else ["disabled"])
        for box in (self.in_box, self.out_box):
            box.state(["readonly"] if idle else ["disabled"])
        for widget in (*self.scale_inputs, *self.sound_inputs):
            (widget.configure(state="normal" if loaded else "disabled") if isinstance(widget, tk.Scale)
             else widget.state(["!disabled"] if loaded else ["disabled"]))
        if not loaded:
            self.pitch_label.configure(text="Preserved: pitch-shifter index —")
            self.preserved_label.configure(text="Preserved: engine — · variation — · echo — · gyro —")
            for i, (_name, sub) in enumerate(self.knob_labels):
                sub.configure(text=f"byte {26 + i}")
            self.unsent.configure(text="")
            return
        device, original = Preset.decode(session.device), Preset.decode(session.original)
        scale_unknown, sound_unknown = "scale" in session.unknown, "sound" in session.unknown
        for i, (label, dev, orig, mark) in enumerate(self.scale_labels):
            note, fine = self._edit_or_none(self.note_vars[i], 0, 127), self._edit_or_none(self.fine_vars[i], -128, 127)
            label.configure(text=note_label(note, device.pitch_shifter) if note is not None else "?")
            dev.configure(text="unknown" if scale_unknown else f"{device.notes[i]} / {device.microtune[i]:+d}")
            orig.configure(text=f"{original.notes[i]} / {original.microtune[i]:+d}")
            edited = scale_unknown or (note, fine) != (device.notes[i], device.microtune[i])
            mark.configure(text="edit" if edited else "")
        for i, (name, sub) in enumerate(self.knob_labels):
            dev = "unknown" if sound_unknown else str(device.knobs[i])
            sub.configure(text=f"device {dev} · original {original.knobs[i]} · byte {26 + i}")
            edited = sound_unknown or self._edit_or_none(self.knob_vars[i], 0, 255) != device.knobs[i]
            name.configure(text=KNOB_NAMES[i], foreground="#b06d00" if edited else "")
        self.pitch_label.configure(text=f"Preserved: pitch-shifter index {device.pitch_shifter:#05x} (bit 7 of bytes 0-11)")
        self.preserved_label.configure(
            text=f"Preserved: engine {device.engine} · variation {device.variation} · "
                 f"echo {'on' if device.echo else 'off'} · gyro {device.gyro_sensitivity}"
                 + (" (device sound unknown)" if sound_unknown else ""))
        scale, sound = self._dirty_counts()
        self.unsent.configure(text=f"Unsent: scale {'?' if scale_unknown else scale}"
                                   f" · sound {'?' if sound_unknown else sound}")

    def _set_status(self, text: str, error: bool = False) -> None:
        self.status.configure(text=text, foreground="#9b1c1c" if error else "")

    def log(self, line: str) -> None:
        self.log_text.configure(state="normal")
        self.log_text.insert("end", f"{time.strftime('%H:%M:%S')} {line}\n")
        self.log_text.see("end")
        self.log_text.configure(state="disabled")

    def _quit(self) -> None:
        if self.session:
            self.session.transport.close()
        self.root.destroy()


def main() -> None:
    root = tk.Tk()
    App(root)
    root.mainloop()


if __name__ == "__main__":
    main()
