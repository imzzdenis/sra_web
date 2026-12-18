/* app.js — SRA Web UI, AudioWorklet bridge, Web MIDI, and IndexedDB storage */

(() => {
  'use strict';

  const SRA_CMD = {
    START: 0,
    STOP: 1,
    SYNC_START: 2,
    IE_A: 3,
    IE_B: 4,
    IE_C: 5,
    IE_D: 6,
    BREAK: 7,
    FILL_A: 8,
    FILL_B: 9,
    FILL_C: 10,
    FILL_D: 11,
    MAIN_A: 12,
    MAIN_B: 13,
    MAIN_C: 14,
    MAIN_D: 15,
    FADEOUT: 16,
    TEMPO_UP: 17,
    TEMPO_DOWN: 18,
    CHORD_MODE: 19,
    TOGGLE_MBASS: 20,
    TOGGLE_ACC: 21,
    TOGGLE_ACCBASS: 22,
    TOGGLE_DRUM: 23,
    RESET: 26,
    TOGGLE_ON_BASS: 37,
  };

  const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const SLOT_NAMES = [
    'IntroA', 'MainA', 'FillA', 'MainB', 'FillB', 'EndA',
    'IntroB', 'MainC', 'FillC', 'MainD', 'FillD', 'EndB',
    'IntroC', 'EndC', 'IntroD', 'EndD', 'FillE', 'Break',
  ];
  const NNS_DEGREES = ['1', 'b2', '2', 'b3', '3', '4', '#4', '5', 'b6', '6', 'b7', '7'];
  const CHORD_TYPES = [
    { label: 'Maj', intervals: [0, 4, 7], suffix: '' },
    { label: 'm', intervals: [0, 3, 7], suffix: 'm' },
    { label: '7', intervals: [0, 4, 7, 10], suffix: '7' },
    { label: 'maj7', intervals: [0, 4, 7, 11], suffix: 'maj7' },
    { label: 'm7', intervals: [0, 3, 7, 10], suffix: 'm7' },
    { label: 'sus4', intervals: [0, 5, 7], suffix: 'sus4' },
    { label: '7sus4', intervals: [0, 5, 7, 10], suffix: '7sus4' },
    { label: 'dim', intervals: [0, 3, 6], suffix: 'dim' },
    { label: 'aug', intervals: [0, 4, 8], suffix: 'aug' },
    { label: '6', intervals: [0, 4, 7, 9], suffix: '6' },
    { label: 'm6', intervals: [0, 3, 7, 9], suffix: 'm6' },
    { label: 'add9', intervals: [0, 4, 7, 14], suffix: 'add9' },
    { label: '9', intervals: [0, 4, 7, 10, 14], suffix: '9' },
  ];

  const BUILTIN_PADS = [
    { root: 0, intervals: [0, 4, 7], suffix: '', bass: null },      // C
    { root: 5, intervals: [0, 4, 7], suffix: '', bass: null },      // F
    { root: 7, intervals: [0, 4, 7], suffix: '', bass: null },      // G
    { root: 7, intervals: [0, 4, 7], suffix: '', bass: 11 },        // G/B
    { root: 9, intervals: [0, 3, 7], suffix: 'm', bass: null },     // Am
    { root: 2, intervals: [0, 3, 7], suffix: 'm', bass: null },     // Dm
    { root: 4, intervals: [0, 3, 7], suffix: 'm', bass: null },     // Em
    { root: 4, intervals: [0, 4, 7, 10], suffix: '7', bass: null }, // E7
    { root: 0, intervals: [0, 4, 7, 10], suffix: '7', bass: null }, // C7
    { root: 2, intervals: [0, 4, 7, 10], suffix: '7', bass: null }, // D7
    { root: 9, intervals: [0, 4, 7, 10], suffix: '7', bass: null }, // A7
    { root: 5, intervals: [0, 3, 7], suffix: 'm', bass: null },     // Fm
  ];

  const state = {
    chordOffset: clampInt(localStorage.getItem('sra_chord_offset'), -5, 5, 0),
    splitPoint: clampInt(localStorage.getItem('sra_split_point'), 48, 72, 60),
    nnsMode: localStorage.getItem('sra_nns_mode') === '1',
    customEditMode: false,
    editingCustomIdx: -1,
    keyChannel: clampInt(localStorage.getItem('sra_key_channel'), 0, 15, 0),
    ctrlOffset: clampInt(localStorage.getItem('sra_ctrl_offset'), -2, 2, 0),
    reverbLevel: clampInt(localStorage.getItem('sra_rev_level'), 0, 100, 90),
    reverbRoom: clampInt(localStorage.getItem('sra_rev_room'), 0, 100, 40),
    chorusLevel: clampInt(localStorage.getItem('sra_cho_level'), 0, 100, 40),
    midiInDeviceName: localStorage.getItem('sra_midi_in_device_name') || '',
    ctrlDeviceName: localStorage.getItem('sra_ctrl_device_name') || '',
    midiOutDeviceName: localStorage.getItem('sra_midi_out_device_name') || '',
    activeMidiOutput: null,
    customChords: loadCustomChords(),
    audioCtx: null,
    workletNode: null,
    engineReady: false,
    userPickedStyle: false,
    userPickedSf: false,
    lastIeIndex: -1,
    initPromise: null,
    resolveInit: null,
    midiAccess: null,
    activePadNotes: new Map(),
    toastTimer: null,
  };

  function clampInt(val, min, max, def) {
    const n = parseInt(val, 10);
    if (Number.isNaN(n)) return def;
    return Math.max(min, Math.min(max, n));
  }

  function loadCustomChords() {
    try {
      const raw = localStorage.getItem('sra_custom_chords');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr) && arr.length === 12) return arr;
      }
    } catch (_) {}
    return new Array(12).fill(null);
  }

  function saveCustomChords() {
    localStorage.setItem('sra_custom_chords', JSON.stringify(state.customChords));
  }

  /* IndexedDB for large SoundFont & Style persistence */
  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('sra_web_db', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('blobs')) {
          req.result.createObjectStore('blobs');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbSet(key, val) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('blobs', 'readwrite');
      tx.objectStore('blobs').put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbGet(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('blobs', 'readonly');
      const req = tx.objectStore('blobs').get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function fetchWithRetry(url, retries = 2) {
    let lastErr = null;
    for (let i = 0; i <= retries; i++) {
      try {
        const res = await fetch(url);
        if (res.ok) return res;
        lastErr = new Error(`HTTP ${res.status}`);
      } catch (err) {
        lastErr = err;
      }
      if (i < retries) await new Promise((r) => setTimeout(r, 400));
    }
    throw lastErr || new Error('Fetch failed');
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  async function ensureAudioStarted(silent = false) {
    if (state.audioCtx) {
      if (state.audioCtx.state === 'suspended' && !silent) {
        await state.audioCtx.resume().catch(() => {});
      }
      if (state.initPromise) await state.initPromise;
      return;
    }
    state.initPromise = new Promise((resolve) => {
      state.resolveInit = resolve;
    });
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      state.audioCtx = ctx;
      await ctx.audioWorklet.addModule('worklet.js');
      const node = new AudioWorkletNode(ctx, 'sra-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      node.connect(ctx.destination);
      node.port.onmessage = (ev) => onWorkletMessage(ev.data);
      state.workletNode = node;

      let wasmBinary = null;
      try {
        const wasmRes = await fetchWithRetry('sra_wasm.wasm');
        wasmBinary = await wasmRes.arrayBuffer();
      } catch (err) {
        showToast('Failed to fetch sra_wasm.wasm: ' + err.message);
        if (state.resolveInit) state.resolveInit();
        return;
      }

      let ctrlCfg = null;
      let initHex = null;
      try {
        const savedCfg = await idbGet('active_ctrl_cfg');
        if (savedCfg && savedCfg.bytes) {
          ctrlCfg = savedCfg.bytes.slice(0);
        } else {
          const r = await fetch('assets/ctrl.cfg');
          if (r.ok) ctrlCfg = await r.arrayBuffer();
        }
      } catch (_) {}
      try {
        const savedHex = await idbGet('active_init_hex');
        if (savedHex && savedHex.bytes) initHex = savedHex.bytes.slice(0);
      } catch (_) {}

      const initMsg = {
        type: 'init',
        channel: state.keyChannel,
        offset: state.ctrlOffset,
        splitPoint: state.splitPoint,
        wasmBinary,
        ctrlCfg,
        initHex,
      };
      const xfer = [wasmBinary];
      if (ctrlCfg) xfer.push(ctrlCfg);
      if (initHex) xfer.push(initHex);
      node.port.postMessage(initMsg, xfer);
      await state.initPromise;
    } catch (err) {
      if (state.audioCtx) {
        try { state.audioCtx.close(); } catch (_) {}
      }
      state.audioCtx = null;
      state.workletNode = null;
      state.initPromise = null;
      if (!silent) {
        showToast('AudioWorklet init failed (use http://localhost or https://): ' + err.message);
      }
      if (state.resolveInit) {
        state.resolveInit();
        state.resolveInit = null;
      }
    }
  }

  function postToWorklet(msg, transfer) {
    if (state.workletNode) {
      state.workletNode.port.postMessage(msg, transfer || []);
    }
  }

  async function onWorkletMessage(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'ready') {
      state.engineReady = !!msg.ok;
      if (state.resolveInit) {
        state.resolveInit();
        state.resolveInit = null;
      }
      if (state.engineReady) {
        postToWorklet({
          type: 'setEffects',
          reverbLevel: state.reverbLevel,
          reverbRoom: state.reverbRoom,
          chorusLevel: state.chorusLevel,
        });
        postToWorklet({ type: 'setMidiOutEnabled', enabled: !!state.midiOutDeviceName });
        await restoreSavedAssets();
      } else {
        showToast('Engine initialization failed');
      }
    } else if (msg.type === 'styleLoaded') {
      document.getElementById('tvStyleName').textContent =
        msg.ok ? `Style: ${msg.name}` : 'Style: (Load failed)';
      showToast(msg.ok ? `Style loaded: ${msg.name}` : `Invalid style: ${msg.name}`);
    } else if (msg.type === 'sfLoaded') {
      document.getElementById('tvSfStatus').textContent =
        msg.ok ? `SF2: ${msg.name}` : 'SF2: Load failed';
      showToast(msg.ok ? `SoundFont loaded: ${msg.name}` : 'Failed to load SoundFont');
    } else if (msg.type === 'status') {
      updateStatusUi(msg.status);
    } else if (msg.type === 'midiOut') {
      forwardMidiOut(msg.bytes);
    } else if (msg.type === 'error') {
      if (state.resolveInit) {
        state.resolveInit();
        state.resolveInit = null;
      }
      showToast('WASM error: ' + msg.message);
    }
  }

  async function restoreSavedAssets() {
    if (!state.userPickedStyle) {
      try {
        const savedStyle = await idbGet('active_style');
        if (!state.userPickedStyle) {
          if (savedStyle && savedStyle.bytes) {
            const buf = savedStyle.bytes.slice(0);
            postToWorklet({ type: 'loadStyle', bytes: buf, name: savedStyle.name, srcType: 0 }, [buf]);
          } else {
            await loadDefaultStyle();
          }
        }
      } catch (_) {
        if (!state.userPickedStyle) await loadDefaultStyle();
      }
    }

    if (!state.userPickedSf) {
      try {
        const savedSf = await idbGet('active_sf');
        if (!state.userPickedSf) {
          if (savedSf && savedSf.bytes) {
            document.getElementById('tvSfStatus').textContent = 'SF2: Loading…';
            const buf = savedSf.bytes.slice(0);
            postToWorklet({ type: 'loadSoundFont', bytes: buf, name: savedSf.name }, [buf]);
          } else {
            await loadDefaultSoundFont();
          }
        }
      } catch (_) {}
    }
  }

  async function loadDefaultStyle() {
    try {
      const res = await fetchWithRetry('assets/style0.mid');
      if (state.userPickedStyle) return;
      const buf = await res.arrayBuffer();
      postToWorklet({ type: 'loadStyle', bytes: buf, name: 'style0.mid', srcType: 0 }, [buf]);
    } catch (_) {}
  }

  async function loadDefaultSoundFont() {
    try {
      document.getElementById('tvSfStatus').textContent = 'SF2: Loading…';
      const res = await fetchWithRetry('assets/default.sf3');
      if (state.userPickedSf) return;
      const buf = await res.arrayBuffer();
      postToWorklet({ type: 'loadSoundFont', bytes: buf, name: 'GeneralUser-GS (SF3)' }, [buf]);
    } catch (_) {
      document.getElementById('tvSfStatus').textContent = 'SF2: None (pick .sf2/.sf3)';
    }
  }

  function updateStatusUi(st) {
    if (!st) return;
    document.getElementById('tvTempoSig').textContent = `${st.tempo} BPM  ${st.beatsPerBar}/${st.noteValue}`;
    document.getElementById('tvChord').textContent = st.chordName || '---';
    const slotLabel = (st.activeSlot >= 0 && st.activeSlot < SLOT_NAMES.length)
      ? SLOT_NAMES[st.activeSlot] : 'Bar';
    let beatText = '[STOP]';
    if (st.playing) {
      beatText = `${slotLabel} ${st.currentBar}/${st.totalBars}  ${st.beatStr || st.currentBeat}`;
    } else if (st.syncStart) {
      beatText = '[SYNC]';
    }
    document.getElementById('tvBeat').textContent = beatText;

    const btnStart = document.getElementById('btnStart');
    btnStart.textContent = st.playing ? 'STOP' : 'START';
    btnStart.classList.toggle('playing', !!st.playing);

    document.getElementById('btnSyncStart').classList.toggle('active-warn', !!st.syncStart);
    document.getElementById('btnFadeout').classList.toggle('active-warn', !!st.fadeout);

    document.getElementById('btnPartDrum').classList.toggle('active', !!st.partDrum);
    document.getElementById('btnPartBass').classList.toggle('active', !!st.partBass);
    document.getElementById('btnPartAcc').classList.toggle('active', !!st.partAcc);
    document.getElementById('btnPartMbass').classList.toggle('active', !!st.partMbass);

    // Highlight active Main slot (1=A, 3=B, 7=C, 9=D)
    const mainSlots = [1, 3, 7, 9];
    ['btnMainA', 'btnMainB', 'btnMainC', 'btnMainD'].forEach((id, i) => {
      document.getElementById(id).classList.toggle('active', st.activeSlot === mainSlots[i]);
    });

    if (!st.iePending) state.lastIeIndex = -1;
    // Highlight I/E pending (1 = orange Ending, 2 = green Intro)
    ['btnIeA', 'btnIeB', 'btnIeC', 'btnIeD'].forEach((id, i) => {
      const el = document.getElementById(id);
      const isTarget = (state.lastIeIndex < 0) || (state.lastIeIndex === i);
      el.classList.toggle('active', isTarget && st.iePending === 1);
      el.classList.toggle('active-intro', isTarget && st.iePending === 2);
    });

    document.getElementById('chkOnBass').checked = !!st.onBass;
  }

  /* Chord pad label formatting & MIDI note generation (matching MainActivity.kt) */
  function formatChordLabel(rootPc, suffix, bassPc) {
    const useNns = state.nnsMode && !state.customEditMode;
    if (useNns) {
      const r = ((rootPc % 12) + 12) % 12;
      const nnsSuffix = suffix.replace(/7/g, '⁷');
      let label = NNS_DEGREES[r] + nnsSuffix;
      if (bassPc !== null && bassPc !== undefined) {
        const b = ((bassPc % 12) + 12) % 12;
        if (b !== r) label += '/' + NNS_DEGREES[b];
      }
      return label;
    }

    const r = (((rootPc + state.chordOffset) % 12) + 12) % 12;
    let label = NOTE_NAMES[r] + suffix;
    if (bassPc !== null && bassPc !== undefined) {
      const b = (((bassPc + state.chordOffset) % 12) + 12) % 12;
      if (b !== r) label += '/' + NOTE_NAMES[b];
    }
    return label;
  }

  function buildChordNotes(padDef) {
    const transposedRootPc = (((padDef.root + state.chordOffset) % 12) + 12) % 12;
    const maxInterval = Math.max(...padDef.intervals, 0);
    let rootNote = 36 + transposedRootPc;
    while (rootNote + maxInterval >= state.splitPoint && rootNote - 12 >= 24) {
      rootNote -= 12;
    }
    const notes = [];
    if (padDef.bass !== null && padDef.bass !== undefined && padDef.bass !== padDef.root) {
      const transposedBassPc = (((padDef.bass + state.chordOffset) % 12) + 12) % 12;
      const diff = (transposedRootPc - transposedBassPc + 12) % 12;
      notes.push(rootNote - diff);
    }
    for (const iv of padDef.intervals) {
      notes.push(rootNote + iv);
    }
    return notes;
  }

  function updateChordPadLabels() {
    document.querySelectorAll('#chordGrid .chord-pad').forEach((el) => {
      const idx = parseInt(el.dataset.pad, 10);
      const pad = BUILTIN_PADS[idx];
      el.textContent = formatChordLabel(pad.root, pad.suffix, pad.bass);
    });

    document.querySelectorAll('#customGrid .custom-pad').forEach((el) => {
      const idx = parseInt(el.dataset.custom, 10);
      const c = state.customChords[idx];
      if (!c) {
        el.textContent = '';
      } else {
        el.textContent = formatChordLabel(c.root, c.suffix, c.bass);
      }
      el.classList.toggle('edit-mode', !!state.customEditMode);
    });

    const natBtn = document.getElementById('btnChordNatural');
    if (state.chordOffset > 0) natBtn.textContent = `Natural (+${state.chordOffset})`;
    else if (state.chordOffset < 0) natBtn.textContent = `Natural (${state.chordOffset})`;
    else natBtn.textContent = 'Natural (0)';

    document.getElementById('btnChordFlat').disabled = state.chordOffset <= -5;
    document.getElementById('btnChordSharp').disabled = state.chordOffset >= 5;
    document.getElementById('btnNnsToggle').classList.toggle('active-cyan', state.nnsMode && !state.customEditMode);
    document.getElementById('btnCustomChord').classList.toggle('active-warn', state.customEditMode);
  }

  async function pressChordPad(keyId, padDef, el) {
    await ensureAudioStarted();
    if (!padDef) return;
    el.classList.add('pressed');
    const notes = buildChordNotes(padDef);
    state.activePadNotes.set(keyId, notes);
    for (const n of notes) {
      postToWorklet({ type: 'midiIn', status: 0x90, data1: n, data2: 100 });
    }
  }

  function releaseChordPad(keyId, el) {
    el.classList.remove('pressed');
    const notes = state.activePadNotes.get(keyId);
    if (!notes) return;
    state.activePadNotes.delete(keyId);
    for (const n of notes) {
      postToWorklet({ type: 'midiIn', status: 0x80, data1: n, data2: 0 });
    }
  }

  function forwardMidiOut(buffer) {
    const out = state.activeMidiOutput;
    if (!out || !buffer) return;
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i + 2 < bytes.length; i += 3) {
      const b0 = bytes[i];
      if (b0 < 0x80) continue;
      if (b0 >= 0xF8) {
        out.send([b0]);
      } else {
        const hi = b0 & 0xF0;
        if (hi === 0xC0 || hi === 0xD0) {
          out.send([b0, bytes[i + 1] & 0x7F]);
        } else if (hi !== 0xF0) {
          out.send([b0, bytes[i + 1] & 0x7F, bytes[i + 2] & 0x7F]);
        }
      }
    }
  }

  function updateActiveMidiOutput() {
    state.activeMidiOutput = null;
    if (state.midiAccess && state.midiOutDeviceName) {
      for (const output of state.midiAccess.outputs.values()) {
        const name = output.name || '';
        if (name === state.midiOutDeviceName) {
          state.activeMidiOutput = output;
          break;
        }
      }
    }
    postToWorklet({ type: 'setMidiOutEnabled', enabled: !!state.midiOutDeviceName });
  }

  /* Web MIDI API */
  async function initWebMidi() {
    const statusEl = document.getElementById('tvMidiStatus');
    if (!navigator.requestMIDIAccess) {
      statusEl.textContent = 'MIDI: Unsupported';
      return;
    }
    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      state.midiAccess = access;
      refreshMidiDevices();
      access.onstatechange = () => refreshMidiDevices();
    } catch (_) {
      statusEl.textContent = 'MIDI: Unavailable';
    }
  }

  function refreshMidiDevices() {
    if (!state.midiAccess) return;
    const selIn = document.getElementById('selMidiInDevice');
    const selCtrl = document.getElementById('selCtrlDevice');
    const prevIn = state.midiInDeviceName;
    const prevCtrl = state.ctrlDeviceName;
    selIn.innerHTML = '<option value="">All Devices</option>';
    selCtrl.innerHTML = '<option value="">None (Disabled)</option>';
    const seenNames = new Set();
    let count = 0;
    for (const input of state.midiAccess.inputs.values()) {
      count++;
      const devName = input.name || `MIDI Input ${count}`;
      if (!seenNames.has(devName)) {
        seenNames.add(devName);
        const optIn = document.createElement('option');
        optIn.value = devName;
        optIn.textContent = devName;
        selIn.appendChild(optIn);

        const optCtrl = document.createElement('option');
        optCtrl.value = devName;
        optCtrl.textContent = devName;
        selCtrl.appendChild(optCtrl);
      }
      input.onmidimessage = (ev) => {
        const d = ev.data;
        if (!d || d.length < 2) return;
        let msgType = null;
        if (state.ctrlDeviceName && devName === state.ctrlDeviceName) {
          msgType = 'midiCtrlIn';
        } else if (!state.midiInDeviceName || devName === state.midiInDeviceName) {
          msgType = 'midiIn';
        }
        if (!msgType) return;
        ensureAudioStarted().then(() => {
          postToWorklet({ type: msgType, status: d[0], data1: d[1], data2: d.length > 2 ? d[2] : 0 });
        });
      };
    }
    if (prevIn && !seenNames.has(prevIn)) {
      const opt = document.createElement('option');
      opt.value = prevIn;
      opt.textContent = `${prevIn} (Offline)`;
      selIn.appendChild(opt);
    }
    if (prevCtrl && !seenNames.has(prevCtrl)) {
      const opt = document.createElement('option');
      opt.value = prevCtrl;
      opt.textContent = `${prevCtrl} (Offline)`;
      selCtrl.appendChild(opt);
    }
    selIn.value = prevIn;
    selCtrl.value = prevCtrl;

    const selOut = document.getElementById('selMidiOutDevice');
    const prevOut = state.midiOutDeviceName;
    selOut.innerHTML = '<option value="">None (Disabled)</option>';
    const seenOut = new Set();
    let outIdx = 0;
    for (const output of state.midiAccess.outputs.values()) {
      outIdx++;
      const outName = output.name || `MIDI Output ${outIdx}`;
      if (!seenOut.has(outName)) {
        seenOut.add(outName);
        const optOut = document.createElement('option');
        optOut.value = outName;
        optOut.textContent = outName;
        selOut.appendChild(optOut);
      }
    }
    if (prevOut && !seenOut.has(prevOut)) {
      const opt = document.createElement('option');
      opt.value = prevOut;
      opt.textContent = `${prevOut} (Offline)`;
      selOut.appendChild(opt);
    }
    selOut.value = prevOut;
    updateActiveMidiOutput();

    document.getElementById('tvMidiStatus').textContent =
      count > 0 ? `MIDI: Connected (${count})` : 'MIDI: Disconnected';
  }

  /* Wire buttons & modals */
  function bindCommand(id, cmd) {
    document.getElementById(id).addEventListener('click', async () => {
      await ensureAudioStarted();
      postToWorklet({ type: 'command', cmd });
    });
  }

  function bindTempoRepeat(id, cmd) {
    const el = document.getElementById(id);
    let delayTimer = null;
    let repeatTimer = null;
    let held = false;
    const stop = () => {
      held = false;
      clearTimeout(delayTimer);
      clearInterval(repeatTimer);
      delayTimer = null;
      repeatTimer = null;
      el.classList.remove('pressed');
    };
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', async (e) => {
      e.preventDefault();
      stop();
      held = true;
      el.classList.add('pressed');
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      await ensureAudioStarted();
      postToWorklet({ type: 'command', cmd });
      if (!held) return;
      delayTimer = setTimeout(() => {
        if (!held) return;
        repeatTimer = setInterval(() => {
          postToWorklet({ type: 'command', cmd });
        }, 65);
      }, 400);
    });
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
    el.addEventListener('lostpointercapture', stop);
  }

  function setupUi() {
    bindCommand('btnStart', SRA_CMD.START);
    bindCommand('btnSyncStart', SRA_CMD.SYNC_START);
    bindCommand('btnFadeout', SRA_CMD.FADEOUT);
    bindTempoRepeat('btnTempoDown', SRA_CMD.TEMPO_DOWN);
    bindTempoRepeat('btnTempoUp', SRA_CMD.TEMPO_UP);
    bindCommand('btnReset', SRA_CMD.RESET);

    ['btnIeA', 'btnIeB', 'btnIeC', 'btnIeD'].forEach((id, idx) => {
      const cmd = SRA_CMD.IE_A + idx;
      document.getElementById(id).addEventListener('click', async () => {
        state.lastIeIndex = idx;
        await ensureAudioStarted();
        postToWorklet({ type: 'command', cmd });
      });
    });

    bindCommand('btnMainA', SRA_CMD.MAIN_A);
    bindCommand('btnMainB', SRA_CMD.MAIN_B);
    bindCommand('btnMainC', SRA_CMD.MAIN_C);
    bindCommand('btnMainD', SRA_CMD.MAIN_D);

    bindCommand('btnFillA', SRA_CMD.FILL_A);
    bindCommand('btnFillB', SRA_CMD.FILL_B);
    bindCommand('btnFillC', SRA_CMD.FILL_C);
    bindCommand('btnFillD', SRA_CMD.FILL_D);
    bindCommand('btnBreak', SRA_CMD.BREAK);

    bindCommand('btnPartDrum', SRA_CMD.TOGGLE_DRUM);
    bindCommand('btnPartBass', SRA_CMD.TOGGLE_ACCBASS);
    bindCommand('btnPartAcc', SRA_CMD.TOGGLE_ACC);
    bindCommand('btnPartMbass', SRA_CMD.TOGGLE_MBASS);

    document.getElementById('btnChordFlat').addEventListener('click', () => {
      if (state.chordOffset > -5) {
        state.chordOffset--;
        localStorage.setItem('sra_chord_offset', String(state.chordOffset));
        updateChordPadLabels();
      }
    });
    document.getElementById('btnChordNatural').addEventListener('click', () => {
      state.chordOffset = 0;
      localStorage.setItem('sra_chord_offset', '0');
      updateChordPadLabels();
    });
    document.getElementById('btnChordSharp').addEventListener('click', () => {
      if (state.chordOffset < 5) {
        state.chordOffset++;
        localStorage.setItem('sra_chord_offset', String(state.chordOffset));
        updateChordPadLabels();
      }
    });

    document.getElementById('btnNnsToggle').addEventListener('click', () => {
      state.nnsMode = !state.nnsMode;
      localStorage.setItem('sra_nns_mode', state.nnsMode ? '1' : '0');
      updateChordPadLabels();
    });

    document.getElementById('btnCustomChord').addEventListener('click', () => {
      state.customEditMode = !state.customEditMode;
      updateChordPadLabels();
    });

    /* Built-in chord pads */
    document.querySelectorAll('#chordGrid .chord-pad').forEach((el) => {
      const idx = parseInt(el.dataset.pad, 10);
      const key = 'b_' + idx;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        pressChordPad(key, BUILTIN_PADS[idx], el);
      });
      el.addEventListener('pointerup', () => releaseChordPad(key, el));
      el.addEventListener('pointercancel', () => releaseChordPad(key, el));
    });

    /* Custom chord pads */
    document.querySelectorAll('#customGrid .custom-pad').forEach((el) => {
      const idx = parseInt(el.dataset.custom, 10);
      const key = 'c_' + idx;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (state.customEditMode) {
          openCustomChordModal(idx);
          return;
        }
        el.setPointerCapture(e.pointerId);
        pressChordPad(key, state.customChords[idx], el);
      });
      el.addEventListener('pointerup', () => releaseChordPad(key, el));
      el.addEventListener('pointercancel', () => releaseChordPad(key, el));
    });

    /* File pickers (open synchronously to preserve user gesture, then await engine) */
    async function loadStyleFile(file) {
      if (!file) return;
      state.userPickedStyle = true;
      await ensureAudioStarted();
      const buf = await file.arrayBuffer();
      await idbSet('active_style', { name: file.name, bytes: buf.slice(0) }).catch(() => {});
      postToWorklet({ type: 'loadStyle', bytes: buf, name: file.name, srcType: 0 }, [buf]);
    }

    document.getElementById('btnLoadStyle').addEventListener('click', () => {
      document.getElementById('fileStyle').click();
    });
    document.getElementById('fileStyle').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      await loadStyleFile(file);
    });

    /* Full-screen drag-and-drop -> load as Style file */
    const dropOverlay = document.getElementById('dropOverlay');
    let dragDepth = 0;
    const hasFileDrag = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');

    window.addEventListener('dragenter', (e) => {
      if (!hasFileDrag(e)) return;
      e.preventDefault();
      dragDepth++;
      dropOverlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => {
      if (!hasFileDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFileDrag(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropOverlay.classList.add('hidden');
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragDepth = 0;
      dropOverlay.classList.add('hidden');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) await loadStyleFile(file);
    });

    document.getElementById('btnLoadSf2').addEventListener('click', () => {
      document.getElementById('fileSf2').click();
    });
    document.getElementById('fileSf2').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      state.userPickedSf = true;
      await ensureAudioStarted();
      document.getElementById('tvSfStatus').textContent = 'SF2: Loading…';
      const buf = await file.arrayBuffer();
      await idbSet('active_sf', { name: file.name, bytes: buf.slice(0) }).catch(() => {});
      postToWorklet({ type: 'loadSoundFont', bytes: buf, name: file.name }, [buf]);
    });

    /* Settings modal */
    const settingsModal = document.getElementById('settingsModal');
    document.getElementById('btnSettings').addEventListener('click', () => {
      settingsModal.classList.remove('hidden');
    });
    document.getElementById('btnSettingsClose').addEventListener('click', () => {
      settingsModal.classList.add('hidden');
    });

    const copyrightModal = document.getElementById('copyrightModal');
    document.getElementById('lnkCopyright').addEventListener('click', (e) => {
      e.preventDefault();
      copyrightModal.classList.remove('hidden');
    });
    document.getElementById('btnCopyrightClose').addEventListener('click', () => {
      copyrightModal.classList.add('hidden');
    });

    const rngSplit = document.getElementById('rngSplitPoint');
    const updateSplitLbl = () => {
      const n = state.splitPoint;
      const oct = Math.floor(n / 12) - 1;
      document.getElementById('lblSplitPoint').textContent = `${NOTE_NAMES[n % 12]}${oct} (${n})`;
    };
    rngSplit.value = String(state.splitPoint);
    updateSplitLbl();
    rngSplit.addEventListener('input', () => {
      state.splitPoint = parseInt(rngSplit.value, 10);
      localStorage.setItem('sra_split_point', String(state.splitPoint));
      updateSplitLbl();
      postToWorklet({ type: 'setSplitPoint', note: state.splitPoint });
    });

    document.getElementById('chkOnBass').addEventListener('change', async () => {
      await ensureAudioStarted();
      postToWorklet({ type: 'command', cmd: SRA_CMD.TOGGLE_ON_BASS });
    });

    const selKeyCh = document.getElementById('selKeyChannel');
    const selCtrlOff = document.getElementById('selCtrlOffset');
    selKeyCh.value = String(state.keyChannel);
    selCtrlOff.value = String(state.ctrlOffset);
    const reinitChannel = () => {
      localStorage.setItem('sra_key_channel', String(state.keyChannel));
      localStorage.setItem('sra_ctrl_offset', String(state.ctrlOffset));
      if (state.workletNode) {
        postToWorklet({
          type: 'init',
          channel: state.keyChannel,
          offset: state.ctrlOffset,
          splitPoint: state.splitPoint,
        });
        showToast('Applied channel/offset');
      }
    };
    selKeyCh.addEventListener('change', () => {
      state.keyChannel = parseInt(selKeyCh.value, 10);
      reinitChannel();
    });
    selCtrlOff.addEventListener('change', () => {
      state.ctrlOffset = parseInt(selCtrlOff.value, 10);
      reinitChannel();
    });

    document.getElementById('selMidiInDevice').addEventListener('change', (e) => {
      state.midiInDeviceName = e.target.value;
      localStorage.setItem('sra_midi_in_device_name', state.midiInDeviceName);
    });

    document.getElementById('selCtrlDevice').addEventListener('change', (e) => {
      state.ctrlDeviceName = e.target.value;
      localStorage.setItem('sra_ctrl_device_name', state.ctrlDeviceName);
    });

    document.getElementById('selMidiOutDevice').addEventListener('change', (e) => {
      state.midiOutDeviceName = e.target.value;
      localStorage.setItem('sra_midi_out_device_name', state.midiOutDeviceName);
      updateActiveMidiOutput();
    });

    document.getElementById('btnPickCtrlCfg').addEventListener('click', async () => {
      await ensureAudioStarted();
      document.getElementById('fileCtrlCfg').click();
    });
    document.getElementById('fileCtrlCfg').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const buf = await file.arrayBuffer();
      await idbSet('active_ctrl_cfg', { name: file.name, bytes: buf.slice(0) }).catch(() => {});
      postToWorklet({ type: 'writeCfgFile', filename: 'ctrl.cfg', bytes: buf }, [buf]);
      postToWorklet({
        type: 'init',
        channel: state.keyChannel,
        offset: state.ctrlOffset,
        splitPoint: state.splitPoint,
      });
      showToast(`Loaded ${file.name}`);
    });

    document.getElementById('btnPickInitHex').addEventListener('click', async () => {
      await ensureAudioStarted();
      document.getElementById('fileInitHex').click();
    });
    document.getElementById('fileInitHex').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const buf = await file.arrayBuffer();
      await idbSet('active_init_hex', { name: file.name, bytes: buf.slice(0) }).catch(() => {});
      postToWorklet({ type: 'writeCfgFile', filename: 'sra_init.hex', bytes: buf }, [buf]);
      postToWorklet({
        type: 'init',
        channel: state.keyChannel,
        offset: state.ctrlOffset,
        splitPoint: state.splitPoint,
      });
      showToast(`Loaded ${file.name}`);
    });

    const bindFxSlider = (id, lblId, key, prop) => {
      const el = document.getElementById(id);
      const lbl = document.getElementById(lblId);
      el.value = String(state[prop]);
      lbl.textContent = `${state[prop]}%`;
      el.addEventListener('input', () => {
        state[prop] = parseInt(el.value, 10);
        localStorage.setItem(key, String(state[prop]));
        lbl.textContent = `${state[prop]}%`;
        postToWorklet({
          type: 'setEffects',
          reverbLevel: state.reverbLevel,
          reverbRoom: state.reverbRoom,
          chorusLevel: state.chorusLevel,
        });
      });
    };
    bindFxSlider('rngReverbLevel', 'lblReverbLevel', 'sra_rev_level', 'reverbLevel');
    bindFxSlider('rngReverbRoom', 'lblReverbRoom', 'sra_rev_room', 'reverbRoom');
    bindFxSlider('rngChorusLevel', 'lblChorusLevel', 'sra_cho_level', 'chorusLevel');

    document.getElementById('btnResetDefaultStyle').addEventListener('click', async () => {
      await ensureAudioStarted();
      await idbSet('active_style', null).catch(() => {});
      await loadDefaultStyle();
    });
    document.getElementById('btnResetDefaultSf').addEventListener('click', async () => {
      await ensureAudioStarted();
      await idbSet('active_sf', null).catch(() => {});
      await loadDefaultSoundFont();
    });

    /* Custom chord modal */
    const selRoot = document.getElementById('selCustomRoot');
    const selType = document.getElementById('selCustomType');
    const selBass = document.getElementById('selCustomBass');
    NOTE_NAMES.forEach((n, i) => {
      selRoot.add(new Option(n, String(i)));
    });
    CHORD_TYPES.forEach((t, i) => {
      selType.add(new Option(t.label, String(i)));
    });
    selBass.add(new Option('None (Same as Root)', '-1'));
    NOTE_NAMES.forEach((n, i) => {
      selBass.add(new Option(n, String(i)));
    });

    document.getElementById('btnCustomCancel').addEventListener('click', () => {
      document.getElementById('customChordModal').classList.add('hidden');
    });
    document.getElementById('btnCustomClear').addEventListener('click', () => {
      if (state.editingCustomIdx >= 0) {
        state.customChords[state.editingCustomIdx] = null;
        saveCustomChords();
        updateChordPadLabels();
      }
      document.getElementById('customChordModal').classList.add('hidden');
    });
    document.getElementById('btnCustomSave').addEventListener('click', () => {
      if (state.editingCustomIdx >= 0) {
        const root = parseInt(selRoot.value, 10);
        const typeIdx = parseInt(selType.value, 10);
        const bassVal = parseInt(selBass.value, 10);
        const t = CHORD_TYPES[typeIdx];
        state.customChords[state.editingCustomIdx] = {
          root,
          typeIdx,
          intervals: t.intervals,
          suffix: t.suffix,
          bass: bassVal >= 0 ? bassVal : null,
        };
        saveCustomChords();
        updateChordPadLabels();
      }
      document.getElementById('customChordModal').classList.add('hidden');
    });

    updateChordPadLabels();
    initWebMidi();
    ensureAudioStarted(true);
  }

  function openCustomChordModal(idx) {
    state.editingCustomIdx = idx;
    document.getElementById('customChordTitle').textContent = `Edit Custom Chord #${idx + 1}`;
    const existing = state.customChords[idx];
    document.getElementById('selCustomRoot').value = existing ? String(existing.root) : '0';
    document.getElementById('selCustomType').value = existing ? String(existing.typeIdx || 0) : '0';
    document.getElementById('selCustomBass').value = existing && existing.bass !== null ? String(existing.bass) : '-1';
    document.getElementById('customChordModal').classList.remove('hidden');
  }

  setupUi();
})();
