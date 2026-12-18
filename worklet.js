/* worklet.js — Real-time AudioWorkletProcessor for SRA Web */
import createSraWasm from './sra_wasm.js';

if (typeof globalThis.performance === 'undefined') {
  globalThis.performance = { now: () => Date.now() };
}

class SraProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mod = null;
    this.ready = false;
    this.hasFluidSynth = false;
    this.midiOutEnabled = false;
    this.framesRendered = 0;
    this.pollCounter = 0;

    this.intsPtr = 0;
    this.chordPtr = 0;
    this.beatPtr = 0;
    this.outLPtr = 0;
    this.outRPtr = 0;

    this.port.onmessage = (ev) => this.handleMessage(ev.data);
  }

  async handleMessage(msg) {
    if (!msg || !msg.type) return;
    switch (msg.type) {
      case 'init': {
        try {
          if (!this.mod) {
            this.mod = await createSraWasm({
              wasmBinary: msg.wasmBinary,
            });
          }
          if (msg.ctrlCfg) {
            try { this.mod.FS.writeFile('/ctrl.cfg', new Uint8Array(msg.ctrlCfg)); } catch (_) {}
          }
          if (msg.initHex) {
            try { this.mod.FS.writeFile('/sra_init.hex', new Uint8Array(msg.initHex)); } catch (_) {}
          }
          const ok = this.mod._sraweb_init(msg.channel | 0, msg.offset | 0, sampleRate | 0);
          this.hasFluidSynth = (typeof this.mod._sraweb_render_audio === 'function');
          this.intsPtr = this.mod._sraweb_alloc(20 * 4);
          this.chordPtr = this.mod._sraweb_alloc(16);
          this.beatPtr = this.mod._sraweb_alloc(24);
          this.outLPtr = this.mod._sraweb_alloc(128 * 4);
          this.outRPtr = this.mod._sraweb_alloc(128 * 4);
          this.mod._sraweb_set_split_point(msg.splitPoint || 60);
          this.ready = !!ok;
          this.port.postMessage({ type: 'ready', ok: this.ready, hasFluidSynth: this.hasFluidSynth });
          this.postStatus();
        } catch (err) {
          console.error('[SraProcessor init error]', err);
          this.port.postMessage({ type: 'error', message: (err && err.stack) ? err.stack : String(err) });
        }
        break;
      }
      case 'loadStyle': {
        if (!this.ready || !msg.bytes) return;
        try {
          const bytes = new Uint8Array(msg.bytes);
          const ptr = this.mod._sraweb_alloc(bytes.length);
          this.mod.HEAPU8.set(bytes, ptr);
          const ok = this.mod._sraweb_load_style(ptr, bytes.length, msg.srcType || 0);
          this.mod._sraweb_free(ptr);
          this.port.postMessage({ type: 'styleLoaded', ok: !!ok, name: msg.name || '' });
          this.postStatus();
        } catch (err) {
          this.port.postMessage({ type: 'styleLoaded', ok: false, name: (msg.name || '') + ' (' + err + ')' });
        }
        break;
      }
      case 'loadSoundFont': {
        if (!this.ready || !msg.bytes) return;
        try {
          const bytes = new Uint8Array(msg.bytes);
          const sfPath = '/active.sf3';
          try { this.mod.FS.unlink(sfPath); } catch (_) {}
          this.mod.FS.writeFile(sfPath, bytes);
          const pathLen = sfPath.length + 1;
          const p = this.mod._sraweb_alloc(pathLen);
          for (let i = 0; i < sfPath.length; i++) {
            this.mod.HEAPU8[p + i] = sfPath.charCodeAt(i);
          }
          this.mod.HEAPU8[p + sfPath.length] = 0;
          const ok = this.mod._sraweb_load_soundfont(p);
          this.mod._sraweb_free(p);
          this.port.postMessage({ type: 'sfLoaded', ok: !!ok, name: msg.name || '' });
        } catch (err) {
          this.port.postMessage({ type: 'sfLoaded', ok: false, name: (msg.name || '') + ' (' + err + ')' });
        }
        break;
      }
      case 'midiIn': {
        if (this.ready) {
          this.mod._sraweb_midi_in(msg.status | 0, msg.data1 | 0, msg.data2 | 0);
          this.postStatus();
        }
        break;
      }
      case 'midiCtrlIn': {
        if (this.ready) {
          this.mod._sraweb_midi_ctrl_in(msg.status | 0, msg.data1 | 0, msg.data2 | 0);
          this.postStatus();
        }
        break;
      }
      case 'writeCfgFile': {
        if (this.mod && msg.filename && msg.bytes) {
          try {
            this.mod.FS.writeFile('/' + msg.filename, new Uint8Array(msg.bytes));
          } catch (_) {}
        }
        break;
      }
      case 'command': {
        if (this.ready) {
          this.mod._sraweb_command(msg.cmd | 0);
          this.postStatus();
        }
        break;
      }
      case 'setSplitPoint': {
        if (this.ready) this.mod._sraweb_set_split_point(msg.note | 0);
        break;
      }
      case 'setEffects': {
        if (this.ready) {
          this.mod._sraweb_set_effects(msg.reverbLevel | 0, msg.reverbRoom | 0, msg.chorusLevel | 0);
        }
        break;
      }
      case 'setMidiOutEnabled': {
        this.midiOutEnabled = !!msg.enabled;
        break;
      }
    }
  }

  postStatus() {
    if (!this.ready) return;
    const ok = this.mod._sraweb_poll_status(this.intsPtr, this.chordPtr, this.beatPtr);
    if (!ok) return;
    const base = this.intsPtr >> 2;
    const h = this.mod.HEAP32;
    this.port.postMessage({
      type: 'status',
      status: {
        playing: h[base + 0],
        syncStart: h[base + 1],
        fadeout: h[base + 2],
        fillPending: h[base + 3],
        iePending: h[base + 4],
        activeSlot: h[base + 5],
        pendingMainSlot: h[base + 6],
        currentBar: h[base + 7],
        totalBars: h[base + 8],
        currentBeat: h[base + 9],
        tempo: h[base + 10],
        beatsPerBar: h[base + 11],
        noteValue: h[base + 12],
        partDrum: h[base + 13],
        partBass: h[base + 14],
        partAcc: h[base + 15],
        partMbass: h[base + 16],
        onBass: h[base + 17],
        chordMode: h[base + 18],
        lastError: h[base + 19],
        chordName: this.mod.UTF8ToString(this.chordPtr),
        beatStr: this.mod.UTF8ToString(this.beatPtr),
      },
    });
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!this.ready || !out || out.length === 0) return true;

    const frames = out[0].length;
    const nowUsec = Math.floor((this.framesRendered * 1000000) / sampleRate);
    this.framesRendered += frames;

    if (this.hasFluidSynth) {
      const n = this.mod._sraweb_render_audio(nowUsec, this.outLPtr, this.outRPtr, frames);
      if (this.midiOutEnabled && n > 0) {
        const ptr = this.mod._sraweb_drain_buf();
        const copy = this.mod.HEAPU8.slice(ptr, ptr + n * 3);
        this.port.postMessage({ type: 'midiOut', bytes: copy.buffer }, [copy.buffer]);
      }
      const l = this.mod.HEAPF32.subarray(this.outLPtr >> 2, (this.outLPtr >> 2) + frames);
      out[0].set(l);
      if (out.length > 1) {
        const r = this.mod.HEAPF32.subarray(this.outRPtr >> 2, (this.outRPtr >> 2) + frames);
        out[1].set(r);
      }
    } else {
      const n = this.mod._sraweb_step_and_drain(nowUsec, 0);
      if (n > 0) {
        const ptr = this.mod._sraweb_drain_buf();
        const copy = this.mod.HEAPU8.slice(ptr, ptr + n * 3);
        this.port.postMessage({ type: 'midiOut', bytes: copy.buffer }, [copy.buffer]);
      }
    }

    if ((++this.pollCounter % 16) === 0) {
      this.postStatus();
    }
    return true;
  }
}

registerProcessor('sra-processor', SraProcessor);
