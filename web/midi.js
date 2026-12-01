// Web MIDI transport: complete SysEx messages in and out. Chrome/Edge; needs HTTPS or localhost.

/** Ask Chrome for MIDI + SysEx access (shows the permission prompts). */
export async function requestMidi() {
  if (!navigator.requestMIDIAccess) throw new Error("this browser has no Web MIDI: use Chrome or Edge");
  if (!window.isSecureContext) throw new Error("Web MIDI needs https:// or http://localhost");
  return navigator.requestMIDIAccess({ sysex: true });
}

export const portList = (ports) => [...ports.values()].map((p) => ({ id: p.id, name: p.name, state: p.state }));

/**
 * Same shape as the demo device: send, receive(timeoutMs), drain, close. Other MIDI from TERRA
 * (notes, knob CCs) goes to `onChannelMessage(data)` when set.
 */
export class WebMidiTransport {
  constructor(access, inputId, outputId) {
    this.input = access.inputs.get(inputId);
    this.output = access.outputs.get(outputId);
    if (!this.input || !this.output) throw new Error("MIDI port not found: rescan or reconnect");
    this.queue = [];
    this.waiter = null;
    this.onChannelMessage = null;
    this.input.onmidimessage = (event) => {
      const message = new Uint8Array(event.data);
      if (message[0] !== 0xf0) {
        this.onChannelMessage?.(message); // notes, pressure, CCs
        return;
      }
      if (this.waiter) this.waiter(message);
      else this.queue.push(message);
    };
  }

  send(message) {
    this.output.send(message);
  }

  receive(timeoutMs) {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        resolve(null);
      }, timeoutMs);
      this.waiter = (message) => {
        clearTimeout(timer);
        this.waiter = null;
        resolve(message);
      };
    });
  }

  drain() {
    this.queue = [];
  }

  close() {
    this.input.onmidimessage = null;
  }
}
