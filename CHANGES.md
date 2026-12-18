# Changes

## 2026-12-18

* **Updated `libsracore` to 1.18** (synced from `git/sra` v4.34):
  * `.STY`/`.PRS` Format B conversion fixes (`sty.c`, `smf.c`), relaxed `Fill A`/`Fill B` bar checks, and silent 1-bar placeholder synthesis for missing Group 1 base slots (`sracore_style.c`).
* **Full-screen drag-and-drop Style loading** (`index.html`, `style.css`, `app.js`):
  * Dropping any local style file anywhere on the page loads it immediately via `loadStyleFile()` and persists it in `IndexedDB`.
* **Tempo `BPM-` / `BPM+` long-press auto-repeat** (`app.js`):
  * Matches `sra_android` (`400 ms` initial delay, `65 ms` repeat interval) with pointer capture and context-menu suppression.
* **MIDI Output Device mirroring** (`src/sra_web.c`, `worklet.js`, `index.html`, `app.js`):
  * Added `Settings → MIDI Output Device` (default `None (Disabled)`) to forward a copy of generated MIDI output messages (1/2/3-byte framed) via Web MIDI without affecting internal FluidSynth audio synthesis.
