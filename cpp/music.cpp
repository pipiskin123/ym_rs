// The calculations behind the effects and the lyrics, kept free of the C++ standard library
// so that nothing extra has to ship with the app.
#include <math.h>
#include <stddef.h>

extern "C" {

struct Beat {
    float fast_average;  // follows the low notes quickly, for the pulsing backgrounds
    float slow_average;  // follows them slowly, to tell a drum hit from the rest
    float previous;
    float pulse;         // 0..1, jumps on a hit and fades
    float bass;          // level of the low notes now
    float strength;      // of the last hit
    double last_time;
    double last_hit;
    double gaps[12];     // milliseconds between the latest hits
    int gap_count;
    int hits;            // grows by one on every hit
    int bpm;             // 0 while unknown
};

void ym_beat_reset(Beat* b) {
    b->gap_count = 0;
    b->bpm = 0;
}

void ym_beat(Beat* b, const float* bands, size_t count, double now) {
    float low = 0;
    size_t used = count < 5 ? count : 5;
    for (size_t i = 0; i < used; i++) low += bands[i];
    if (used) low /= (float)used;

    double passed = now - b->last_time;
    if (passed < 0) passed = 0;
    if (passed > 250) passed = 250;
    b->last_time = now;
    float steps = (float)(passed / 55.0);

    float rise = low - b->fast_average;
    float hit = (rise > 0 ? rise * 4 : 0) + low * 0.25f;
    if (hit > 1) hit = 1;
    b->fast_average += (low - b->fast_average) * (1 - powf(0.88f, steps));
    float faded = b->pulse * powf(0.78f, steps);
    b->pulse = hit > faded ? hit : faded;
    if (b->pulse < 0.01f) b->pulse = 0;
    b->bass = low;

    // A hit is a quick rise of the low notes above their usual level.
    if (low > b->slow_average * 1.12f + 0.03f && low > b->previous && low > 0.25f && now - b->last_hit > 270) {
        double gap = now - b->last_hit;
        b->last_hit = now;
        if (gap < 1500) {
            if (b->gap_count == 12) {
                for (int i = 1; i < 12; i++) b->gaps[i - 1] = b->gaps[i];
                b->gap_count = 11;
            }
            b->gaps[b->gap_count++] = gap;
        }
        float strength = 0.55f + (low - b->slow_average) * 2.5f;
        b->strength = strength > 1 ? 1 : strength;
        b->hits++;
        if (b->gap_count >= 4) {
            double sorted[12];
            for (int i = 0; i < b->gap_count; i++) {
                int j = i;
                for (; j > 0 && sorted[j - 1] > b->gaps[i]; j--) sorted[j] = sorted[j - 1];
                sorted[j] = b->gaps[i];
            }
            b->bpm = (int)(60000.0 / sorted[b->gap_count / 2] + 0.5);
        }
    }
    b->slow_average += (low - b->slow_average) * (1 - powf(0.94f, (float)(passed / 33.0)));
    b->previous = low;
}

// A vowel in UTF-8, Latin or Russian: its length in bytes, or 0.
static size_t vowel(const unsigned char* s, size_t left) {
    switch (s[0] | 0x20) {
        case 'a': case 'e': case 'i': case 'o': case 'u': case 'y':
            if (s[0] < 0x80) return 1;
    }
    if (left < 2 || (s[0] != 0xD0 && s[0] != 0xD1)) return 0;
    unsigned code = ((s[0] & 0x1F) << 6) | (s[1] & 0x3F);
    if (code >= 0x410 && code <= 0x42F) code += 0x20;  // capital to small
    if (code == 0x401) code = 0x451;
    switch (code) {
        case 0x430: case 0x435: case 0x451: case 0x438: case 0x43E:
        case 0x443: case 0x44B: case 0x44D: case 0x44E: case 0x44F: return 2;
    }
    return 0;
}

// Only lines are timed, so words are estimated: longer by syllables, and a pause after the
// line is not counted as singing. `text` holds words split by single spaces; `out` gets a
// start and an end for each, and the number of words is returned.
size_t ym_word_times(const unsigned char* text, size_t length, double start, double line,
                     double* out, size_t room) {
    if (!length) return 0;
    double total = 0;
    size_t words = 1;
    for (size_t i = 0; i < length; i++) {
        if (text[i] == ' ') words++;
        else if (vowel(text + i, length - i)) total += 1;
    }
    total += 0.35 * (double)words;
    if (words > room) return 0;

    double singing = total * 0.36 > 1 ? total * 0.36 : 1;
    if (singing > line * 0.95) singing = line * 0.95;

    double cursor = start, weight = 0.35;
    size_t word = 0;
    for (size_t i = 0; i <= length; i++) {
        if (i == length || text[i] == ' ') {
            double share = singing * weight / total;
            out[word * 2] = cursor;
            cursor += share;
            out[word * 2 + 1] = cursor;
            word++;
            weight = 0.35;
        } else if (vowel(text + i, length - i)) {
            weight += 1;
        }
    }
    return words;
}

}
