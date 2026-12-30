//! Safe wrappers over the C++ part (cpp/music.cpp).

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Beat {
    fast_average: f32,
    slow_average: f32,
    previous: f32,
    pub pulse: f32,
    pub bass: f32,
    pub strength: f32,
    last_time: f64,
    last_hit: f64,
    gaps: [f64; 12],
    gap_count: i32,
    pub hits: i32,
    pub bpm: i32,
}

extern "C" {
    fn ym_beat_reset(beat: *mut Beat);
    fn ym_beat(beat: *mut Beat, bands: *const f32, count: usize, now: f64);
    fn ym_word_times(text: *const u8, length: usize, start: f64, line: f64, out: *mut f64, room: usize) -> usize;
}

impl Beat {
    pub fn reset(&mut self) {
        // SAFETY: `self` is a valid Beat with the same layout as in C++.
        unsafe { ym_beat_reset(self) }
    }

    /// `now` is in milliseconds and only has to grow.
    pub fn hear(&mut self, bands: &[f32], now: f64) {
        // SAFETY: the pointer and the length come from one slice.
        unsafe { ym_beat(self, bands.as_ptr(), bands.len(), now) }
    }
}

/// Start and end of every word of a line; `words` are split by single spaces.
pub fn word_times(words: &str, start: f64, length: f64) -> Vec<[f64; 2]> {
    let mut out = vec![[0.0; 2]; words.split(' ').count()];
    // SAFETY: `out` has room for two numbers per word, and `room` says how many words fit.
    let count = unsafe { ym_word_times(words.as_ptr(), words.len(), start, length, out.as_mut_ptr().cast(), out.len()) };
    out.truncate(count);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn longer_words_take_longer() {
        let t = word_times("Я приехала", 10.0, 4.0);
        assert_eq!((t.len(), t[0][0]), (2, 10.0));
        assert!(t[1][1] - t[1][0] > 2.0 * (t[0][1] - t[0][0]));
        assert!(t[1][1] <= 14.0);
        assert!(word_times("", 0.0, 1.0).is_empty());
    }

    #[test]
    fn finds_the_tempo() {
        let mut beat = Beat::default();
        for step in 0..300 {
            let now = 1000.0 + f64::from(step) * 25.0;
            // A drum every half second is 120 beats a minute.
            beat.hear(&[if step % 20 == 0 { 0.9 } else { 0.05 }; 5], now);
        }
        assert_eq!(beat.bpm, 120);
        assert!(beat.hits > 10);
    }
}
