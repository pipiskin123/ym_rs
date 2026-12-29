//! 10-band equalizer applied to decoded samples.
use rodio::{source::SeekError, Source};
use std::{f32::consts::PI, sync::{Arc, Mutex}, time::Duration};

pub const FREQUENCIES: [f32; 10] = [31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0];
pub type Gains = Arc<Mutex<[f32; 10]>>;

#[derive(Clone, Copy)]
struct Biquad { b0: f32, b1: f32, b2: f32, a1: f32, a2: f32 }

/// Peaking filter from the Audio EQ Cookbook.
fn peaking(frequency: f32, gain_db: f32, rate: f32) -> Biquad {
    // Bands above the Nyquist frequency would be unstable.
    if gain_db == 0.0 || frequency >= rate * 0.45 {
        return Biquad { b0: 1.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0 };
    }
    let a = 10f32.powf(gain_db / 40.0);
    let w = 2.0 * PI * frequency / rate;
    let alpha = w.sin() / (2.0 * 1.4);
    let a0 = 1.0 + alpha / a;
    Biquad {
        b0: (1.0 + alpha * a) / a0,
        b1: -2.0 * w.cos() / a0,
        b2: (1.0 - alpha * a) / a0,
        a1: -2.0 * w.cos() / a0,
        a2: (1.0 - alpha / a) / a0,
    }
}

pub struct Equalizer<S> {
    inner: S,
    shared: Gains,
    current: [f32; 10],
    filters: [Biquad; 10],
    /// Two delay values per band for each channel.
    state: Vec<[[f32; 2]; 10]>,
    preamp: f32,
    enabled: bool,
    channel: usize,
    rate: u32,
    countdown: u32,
}

impl<S: Source<Item = f32>> Equalizer<S> {
    pub fn new(inner: S, shared: Gains) -> Self {
        let channels = inner.channels().max(1) as usize;
        let mut eq = Self {
            inner,
            shared,
            current: [0.0; 10],
            filters: [peaking(1.0, 0.0, 44100.0); 10],
            state: vec![[[0.0; 2]; 10]; channels],
            preamp: 1.0,
            enabled: false,
            channel: 0,
            rate: 0,
            countdown: 0,
        };
        eq.refresh();
        eq
    }

    fn refresh(&mut self) {
        // Never block the audio thread; a missed update is picked up next time.
        let Ok(gains) = self.shared.try_lock().map(|g| *g) else { return };
        let rate = self.inner.sample_rate();
        if gains == self.current && rate == self.rate {
            return;
        }
        self.current = gains;
        self.rate = rate;
        self.enabled = gains.iter().any(|g| g.abs() > 0.001);
        self.state.iter_mut().for_each(|channel| *channel = [[0.0; 2]; 10]);
        for (i, filter) in self.filters.iter_mut().enumerate() {
            *filter = peaking(FREQUENCIES[i], gains[i], rate as f32);
        }
        // Lower the input by the largest boost to avoid clipping.
        self.preamp = 10f32.powf(-gains.iter().fold(0.0f32, |m, g| m.max(*g)) / 20.0);
    }
}

impl<S: Source<Item = f32>> Iterator for Equalizer<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.countdown == 0 {
            self.refresh();
            self.countdown = 1024;
        }
        self.countdown -= 1;
        let sample = self.inner.next()?;
        // A flat EQ is the common case: skip ten biquad operations per sample.
        if !self.enabled {
            self.channel = (self.channel + 1) % self.state.len();
            return Some(sample);
        }
        let mut x = sample * self.preamp;
        for (f, z) in self.filters.iter().zip(self.state[self.channel].iter_mut()) {
            let y = f.b0 * x + z[0];
            z[0] = f.b1 * x - f.a1 * y + z[1];
            z[1] = f.b2 * x - f.a2 * y;
            x = y;
        }
        self.channel = (self.channel + 1) % self.state.len();
        Some(x.clamp(-1.0, 1.0))
    }
}

impl<S: Source<Item = f32>> Source for Equalizer<S> {
    fn current_span_len(&self) -> Option<usize> { self.inner.current_span_len() }
    fn channels(&self) -> u16 { self.inner.channels() }
    fn sample_rate(&self) -> u32 { self.inner.sample_rate() }
    fn total_duration(&self) -> Option<Duration> { self.inner.total_duration() }
    fn try_seek(&mut self, position: Duration) -> Result<(), SeekError> {
        self.inner.try_seek(position)?;
        self.state.iter_mut().for_each(|c| *c = [[0.0; 2]; 10]);
        self.channel = 0;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;

    fn peak(tone: f32, gains: [f32; 10]) -> f32 {
        let samples: Vec<f32> = (0..44100).map(|i| 0.1 * (2.0 * PI * tone * i as f32 / 44100.0).sin()).collect();
        let eq = Equalizer::new(SamplesBuffer::new(1, 44100, samples), Arc::new(Mutex::new(gains)));
        eq.skip(22050).fold(0.0, |m, x| m.max(x.abs()))
    }

    #[test]
    fn flat_keeps_level() {
        assert!((peak(1000.0, [0.0; 10]) - 0.1).abs() < 0.001);
    }

    #[test]
    fn boost_raises_band_relative_to_others() {
        let mut gains = [0.0; 10];
        gains[5] = 12.0;
        // The boosted tone survives the preamp; a distant one is attenuated by it.
        assert!((peak(1000.0, gains) - 0.1).abs() < 0.005);
        assert!(peak(62.0, gains) < 0.035);
    }
}
