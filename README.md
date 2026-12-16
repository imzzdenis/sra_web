# SRA Web

WebAssembly + `AudioWorklet` port of `sra_android`, powered by **`libsracore`**.

## Live Demo

Try and use SRA Web directly in Chrome / Edge (desktop or Android):
- **https://imzzdenis.github.io/sra_web/**

## Directory Structure

- `index.html`, `style.css`, `app.js` — 1:1 Web UI matching `sra_android` (`activity_main.xml` + `MainActivity.kt`), with Web MIDI API, File API, `localStorage`, and `IndexedDB` persistence.
- `worklet.js` — `AudioWorkletProcessor` running `libsracore` (+ FluidSynth WASM when compiled with `-DUSE_FLUIDSYNTH`) directly on the Web Audio real-time thread (zero 100ms lookahead).
- `src/sra_web.c` — C bridge exposing `sraweb_*` exports to Emscripten WASM.
- `build.sh` — Emscripten (`emcc`) build script producing `sra_wasm.js` + `sra_wasm.wasm`.
- `serve.sh` — Local HTTP server (`http://localhost:8080`, required for `AudioWorklet` and Web MIDI).
- `_headers` — `COOP`/`COEP` headers for Cloudflare Pages / Netlify.
- `assets/style0.mid` — Default built-in style (place `default.sf3` here as well if bundling `GeneralUser-GS (SF3)`).

## Building WASM

1. Activate Emscripten (`emsdk_env.sh`).
2. Build `libsracore` + bridge only (no built-in FluidSynth audio):
   ```bash
   ./build.sh
   ```
3. Build with **FluidSynth + SF3 (Vorbis) support** for full in-worklet audio synthesis:
   ```bash
   FLUIDSYNTH_CFLAGS="-DUSE_FLUIDSYNTH -I/path/to/fluidsynth-wasm/include" \
   FLUIDSYNTH_LIBS="/path/to/fluidsynth-wasm/lib/libfluidsynth.a /path/to/libsndfile.a /path/to/libvorbisfile.a /path/to/libvorbis.a /path/to/libogg.a" \
   ./build.sh
   ```
   (`_sraweb_render_audio` is exported automatically by `build.sh` when `USE_FLUIDSYNTH` is set.)

## Running Locally

```bash
./serve.sh 8080
```
Open `http://localhost:8080` in Chrome / Edge (required for `AudioWorklet` and Web MIDI API; `file://` is blocked by browser security).

## License

**SRA Web** and **`libsracore`** are licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)** — see [LICENSE](LICENSE) for full terms.

This project also integrates compatible open-source components:
- **FluidSynth** (LGPL-2.1-or-later)
- **GLib** / **libsndfile** (LGPL-2.1-or-later)
- **libogg** / **libvorbis** (BSD-3-Clause)
- **PCRE2** (BSD-3-Clause) / **libffi** (MIT)
- **Emscripten** runtime (MIT / NCSA)

Default SoundFont: **GeneralUser GS** by S. Christian Collins (licensed under **GeneralUser GS License v2.0**).
