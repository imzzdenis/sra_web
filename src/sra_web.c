/* sra_web.c — WebAssembly bridge for libsracore (+ optional FluidSynth SF3) */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "sracore.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define SRAWEB_KEEP EMSCRIPTEN_KEEPALIVE
#else
#define SRAWEB_KEEP
#endif

#ifdef USE_FLUIDSYNTH
#include <fluidsynth.h>
#ifdef __EMSCRIPTEN__
#include <pthread.h>
#include <sched.h>
void free_sized(void *ptr, size_t size) { (void)size; free(ptr); }
int pthread_setschedparam(pthread_t t, int policy, const struct sched_param *param) {
    (void)t; (void)policy; (void)param; return 0;
}
int pthread_setname_np(pthread_t t, const char *name) {
    (void)t; (void)name; return 0;
}
#endif
#endif

static SraCore *g_sra = NULL;
static long g_now_usec = 0;
static int g_last_error = 0;

#ifdef USE_FLUIDSYNTH
static fluid_settings_t *g_settings = NULL;
static fluid_synth_t    *g_synth    = NULL;
static int               g_sf_id    = -1;
#endif

/* Ring/batch buffer for draining MIDI output to JS when FluidSynth runs in JS */
#define MAX_DRAIN_BYTES (512 * 3)
static SRABYTE g_drain_buf[MAX_DRAIN_BYTES];

static void on_timer_cb(SraCore *sra, void *ud) {
    (void)ud;
    sracore_set_now_usec(sra, g_now_usec);
}

static void on_error_cb(SraCore *sra, int code, void *ud) {
    (void)sra;
    (void)ud;
    g_last_error = code;
}

static void dispatch_midi_msg(const SRABYTE *msg, int len) {
#ifdef USE_FLUIDSYNTH
    if (!g_synth || len < 1) return;
    int status = msg[0] & 0xF0;
    int ch     = msg[0] & 0x0F;
    switch (status) {
        case 0x80:
            if (len >= 3) fluid_synth_noteoff(g_synth, ch, msg[1] & 0x7F);
            break;
        case 0x90:
            if (len >= 3) {
                int note = msg[1] & 0x7F;
                int vel  = msg[2] & 0x7F;
                if (vel > 0) fluid_synth_noteon(g_synth, ch, note, vel);
                else         fluid_synth_noteoff(g_synth, ch, note);
            }
            break;
        case 0xB0:
            if (len >= 3) fluid_synth_cc(g_synth, ch, msg[1] & 0x7F, msg[2] & 0x7F);
            break;
        case 0xC0:
            if (len >= 2) fluid_synth_program_change(g_synth, ch, msg[1] & 0x7F);
            break;
        case 0xE0:
            if (len >= 3) {
                int val = (msg[1] & 0x7F) | ((msg[2] & 0x7F) << 7);
                fluid_synth_pitch_bend(g_synth, ch, val);
            }
            break;
        default:
            break;
    }
#else
    (void)msg;
    (void)len;
#endif
}

SRAWEB_KEEP
void *sraweb_alloc(int size) {
    return malloc((size_t)(size > 0 ? size : 1));
}

SRAWEB_KEEP
void sraweb_free(void *ptr) {
    free(ptr);
}

SRAWEB_KEEP
int sraweb_init(int channel, int offset, int sample_rate) {
    if (g_sra) {
        sracore_destroy(g_sra);
        g_sra = NULL;
    }
#ifdef USE_FLUIDSYNTH
    if (g_synth)    { delete_fluid_synth(g_synth); g_synth = NULL; }
    if (g_settings) { delete_fluid_settings(g_settings); g_settings = NULL; }
    g_sf_id = -1;

    g_settings = new_fluid_settings();
    if (!g_settings) return 0;
    fluid_settings_setnum(g_settings, "synth.sample-rate", (double)(sample_rate > 0 ? sample_rate : 48000));
    fluid_settings_setint(g_settings, "synth.polyphony", 128);
    fluid_settings_setnum(g_settings, "synth.gain", 0.8);
    g_synth = new_fluid_synth(g_settings);
    if (!g_synth) {
        delete_fluid_settings(g_settings);
        g_settings = NULL;
        return 0;
    }
#else
    (void)sample_rate;
#endif

    g_now_usec = 0;
    g_last_error = 0;

    g_sra = sracore_create();
    if (!g_sra) return 0;

    SraCallbacks cb;
    memset(&cb, 0, sizeof(cb));
    cb.on_timer = on_timer_cb;
    cb.on_error = on_error_cb;
    sracore_set_callbacks(g_sra, &cb);
    sracore_set_channel(g_sra, channel, offset);
    if (sracore_init(g_sra) != 0) {
        sracore_destroy(g_sra);
        g_sra = NULL;
        return 0;
    }
    return 1;
}

SRAWEB_KEEP
void sraweb_set_split_point(int note) {
    if (g_sra) sracore_set_split_point(g_sra, note);
}

SRAWEB_KEEP
int sraweb_load_style(const void *data, int len, int src_type) {
    if (!g_sra || !data || len <= 0) return 0;
    g_last_error = 0;
    return sracore_load_style_memory(g_sra, data, (size_t)len, (SraStyleSource)src_type);
}

SRAWEB_KEEP
int sraweb_load_soundfont(const char *path) {
#ifdef USE_FLUIDSYNTH
    if (!g_synth || !path) return 0;
    if (g_sf_id >= 0) {
        fluid_synth_sfunload(g_synth, g_sf_id, 1);
        g_sf_id = -1;
    }
    int id = fluid_synth_sfload(g_synth, path, 1);
    if (id == FLUID_FAILED) return 0;
    g_sf_id = id;
    return 1;
#else
    (void)path;
    return 0;
#endif
}

SRAWEB_KEEP
void sraweb_set_effects(int reverb_level, int reverb_room, int chorus_level) {
#ifdef USE_FLUIDSYNTH
    if (!g_synth) return;
    double rev_l = (reverb_level < 0 ? 0 : (reverb_level > 100 ? 100 : reverb_level)) / 100.0;
    double rev_r = (reverb_room  < 0 ? 0 : (reverb_room  > 100 ? 100 : reverb_room))  / 100.0;
    double cho_l = (chorus_level < 0 ? 0 : (chorus_level > 100 ? 100 : chorus_level)) / 100.0;
    fluid_synth_reverb_on(g_synth, -1, reverb_level > 0 ? 1 : 0);
    fluid_synth_set_reverb(g_synth, rev_r * 0.9 + 0.1, 0.3, 0.8, rev_l * 0.9);
    fluid_synth_chorus_on(g_synth, -1, chorus_level > 0 ? 1 : 0);
    fluid_synth_set_chorus(g_synth, 3, cho_l * 1.5, 0.3, 8.0, FLUID_CHORUS_MOD_SINE);
#else
    (void)reverb_level; (void)reverb_room; (void)chorus_level;
#endif
}

SRAWEB_KEEP
void sraweb_midi_in(int status, int data1, int data2) {
    if (!g_sra) return;
    sracore_midi_in(g_sra, (SRABYTE)(status & 0xFF), (SRABYTE)(data1 & 0x7F), (SRABYTE)(data2 & 0x7F));
}

SRAWEB_KEEP
int sraweb_midi_ctrl_in(int status, int data1, int data2) {
    if (!g_sra) return 0;
    return sracore_midi_ctrl_in(g_sra, (SRABYTE)(status & 0xFF), (SRABYTE)(data1 & 0x7F), (SRABYTE)(data2 & 0x7F));
}

SRAWEB_KEEP
int sraweb_command(int cmd) {
    if (!g_sra) return 0;
    return sracore_command(g_sra, (SraCommand)cmd);
}

SRAWEB_KEEP
int sraweb_step_and_drain(long now_usec, SRABYTE **out_ptr) {
    if (!g_sra) return 0;
    g_now_usec = now_usec;

    int guard = 0;
    do {
        sracore_step(g_sra);
        if (++guard > 2048) break;
    } while (!sracore_is_ahead(g_sra));

    int count = 0;
    SRABYTE msg[3];
    int len;
    while (count < 512 && (len = sracore_drain_output(g_sra, msg)) > 0) {
        dispatch_midi_msg(msg, len);
        g_drain_buf[count * 3 + 0] = msg[0];
        g_drain_buf[count * 3 + 1] = (len > 1) ? msg[1] : 0;
        g_drain_buf[count * 3 + 2] = (len > 2) ? msg[2] : 0;
        count++;
    }
    if (out_ptr) *out_ptr = g_drain_buf;
    return count;
}

#ifdef USE_FLUIDSYNTH
SRAWEB_KEEP
int sraweb_render_audio(long now_usec, float *out_l, float *out_r, int frames) {
    int n = sraweb_step_and_drain(now_usec, NULL);
    if (g_synth && out_l && out_r && frames > 0) {
        fluid_synth_write_float(g_synth, frames, out_l, 0, 1, out_r, 0, 1);
    }
    return n;
}
#endif

SRAWEB_KEEP
const SRABYTE *sraweb_drain_buf(void) {
    return g_drain_buf;
}

SRAWEB_KEEP
int sraweb_get_status(SraStatus *out) {
    if (!g_sra || !out) return 0;
    return sracore_get_status(g_sra, out);
}

/* Pack key status fields into an int32[16] + 2 strings for simple JS polling */
SRAWEB_KEEP
int sraweb_poll_status(int *ints16, char *chord_out16, char *beat_out24) {
    SraStatus st;
    if (!g_sra || !sracore_get_status(g_sra, &st)) return 0;
    if (ints16) {
        ints16[0]  = st.playing;
        ints16[1]  = st.sync_start;
        ints16[2]  = st.fadeout;
        ints16[3]  = st.fill_pending;
        ints16[4]  = st.ie_pending;
        ints16[5]  = st.active_slot;
        ints16[6]  = st.pending_main_slot;
        ints16[7]  = st.current_bar;
        ints16[8]  = st.total_bars;
        ints16[9]  = st.current_beat;
        ints16[10] = st.tempo;
        ints16[11] = st.beats_per_bar;
        ints16[12] = st.note_value;
        ints16[13] = st.part_drum;
        ints16[14] = st.part_acc_bass;
        ints16[15] = st.part_acc;
        ints16[16] = st.part_mbass;
        ints16[17] = st.on_bass;
        ints16[18] = st.chord_mode;
        ints16[19] = st.last_error ? st.last_error : g_last_error;
    }
    if (chord_out16) {
        strncpy(chord_out16, st.chord_name, 15);
        chord_out16[15] = '\0';
    }
    if (beat_out24) {
        strncpy(beat_out24, st.beat_str, 23);
        beat_out24[23] = '\0';
    }
    return 1;
}
