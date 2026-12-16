#!/usr/bin/env bash
set -euo pipefail

# Build libsracore + sra_web.c to WebAssembly using Emscripten (emcc).
# For built-in SF3 (GeneralUser-GS.sf3) decoding inside the AudioWorklet,
# pass FLUIDSYNTH_CFLAGS and FLUIDSYNTH_LIBS (built with libsndfile + libogg + libvorbis).

if ! command -v emcc >/dev/null 2>&1; then
  echo "Error: emcc (Emscripten SDK) not found in PATH."
  echo "Install emsdk and run: source /path/to/emsdk_env.sh"
  exit 1
fi

if [ -d "./libsracore" ]; then
  CORE_DIR="./libsracore"
else
  CORE_DIR="../git/sra/src/libsracore"
fi

OUT_JS="sra_wasm.js"
EXTRA_CFLAGS="${FLUIDSYNTH_CFLAGS:-}"
EXTRA_LIBS="${FLUIDSYNTH_LIBS:-}"

EXPORTS='["_malloc","_free","_sraweb_alloc","_sraweb_free","_sraweb_init","_sraweb_set_split_point","_sraweb_load_style","_sraweb_load_soundfont","_sraweb_set_effects","_sraweb_midi_in","_sraweb_midi_ctrl_in","_sraweb_command","_sraweb_step_and_drain","_sraweb_drain_buf","_sraweb_poll_status"'
EXTRA_LINK=""
if [[ "${EXTRA_CFLAGS}" == *"USE_FLUIDSYNTH"* ]]; then
  EXPORTS="${EXPORTS}"',"_sraweb_render_audio"'
  EXTRA_LINK="-lc++"
fi
EXPORTS="${EXPORTS}]"

emcc -O2 -std=gnu99 \
  -I"${CORE_DIR}" \
  ${EXTRA_CFLAGS} \
  src/sra_web.c \
  "${CORE_DIR}/sracore.c" \
  "${CORE_DIR}/sracore_chord.c" \
  "${CORE_DIR}/sracore_style.c" \
  "${CORE_DIR}/sracore_engine.c" \
  "${CORE_DIR}/smf.c" \
  "${CORE_DIR}/stl.c" \
  "${CORE_DIR}/sty.c" \
  ${EXTRA_LIBS} \
  ${EXTRA_LINK} \
  -s WASM=1 \
  -s MODULARIZE=1 \
  -s EXPORT_ES6=1 \
  -s USE_ES6_IMPORT_META=0 \
  -s EXPORT_NAME="createSraWasm" \
  -s SINGLE_FILE=0 \
  -s ALLOW_MEMORY_GROWTH=1 \
  -s INITIAL_MEMORY=134217728 \
  -s MAXIMUM_MEMORY=536870912 \
  -s ENVIRONMENT="web,worker,shell" \
  -s EXPORTED_FUNCTIONS="${EXPORTS}" \
  -s EXPORTED_RUNTIME_METHODS='["HEAPU8","HEAP32","HEAPF32","UTF8ToString","FS"]' \
  -o "${OUT_JS}"

echo "Built ${OUT_JS} and sra_wasm.wasm"
