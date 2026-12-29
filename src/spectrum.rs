//! Copies what is being played aside, so the screen can draw a CAVA-like spectrum.
use rodio::{source::SeekError, Source};
use std::{collections::VecDeque, f32::consts::PI, sync::{Arc, Mutex}, time::Duration};

const WINDOW: usize = 2048;
const BANDS: usize = 32;

#[derive(Default)]
pub struct Ring {
    samples: VecDeque<f32>,
    rate: u32,
}

pub type Shared = Arc<Mutex<Ring>>;

pub struct Tap<S> {
    inner: S,
    shared: Shared,
    block: Vec<f32>,
    sum: f32,
    channel: u16,
}

impl<S: Source> Tap<S> {
    pub fn new(inner: S, shared: Shared) -> Self {
        Self { inner, shared, block: Vec::with_capacity(256), sum: 0.0, channel: 0 }
    }
}

impl<S: Source> Iterator for Tap<S> {
    type Item = S::Item;

    fn next(&mut self) -> Option<S::Item> {
        let sample = self.inner.next()?;
        let channels = self.inner.channels().max(1);
        self.sum += sample;
        self.channel += 1;
        if self.channel >= channels {
            self.block.push(self.sum / f32::from(channels));
            (self.sum, self.channel) = (0.0, 0);
            if self.block.len() == 256 {
                // Never block the audio thread; a skipped block is not visible.
                if let Ok(mut ring) = self.shared.try_lock() {
                    ring.rate = self.inner.sample_rate();
                    ring.samples.extend(self.block.iter().copied());
                    let extra = ring.samples.len().saturating_sub(WINDOW);
                    ring.samples.drain(..extra);
                }
                self.block.clear();
            }
        }
        Some(sample)
    }
}

impl<S: Source> Source for Tap<S> {
    fn current_span_len(&self) -> Option<usize> { self.inner.current_span_len() }
    fn channels(&self) -> u16 { self.inner.channels() }
    fn sample_rate(&self) -> u32 { self.inner.sample_rate() }
    fn total_duration(&self) -> Option<Duration> { self.inner.total_duration() }
    fn try_seek(&mut self, position: Duration) -> Result<(), SeekError> {
        self.inner.try_seek(position)?;
        (self.sum, self.channel) = (0.0, 0);
        self.block.clear();
        Ok(())
    }
}

/// Loudness from 0 to 1 in bands spaced evenly by pitch, low to high.
pub fn levels(shared: &Shared) -> Vec<f32> {
    let (samples, rate) = match shared.lock() {
        Ok(ring) if ring.samples.len() == WINDOW => (ring.samples.iter().copied().collect::<Vec<_>>(), ring.rate as f32),
        _ => return vec![0.0; BANDS],
    };
    let windowed: Vec<f32> = samples.iter().enumerate()
        .map(|(i, s)| s * (0.5 - 0.5 * (2.0 * PI * i as f32 / WINDOW as f32).cos()))
        .collect();
    // Goertzel: the strength of one frequency.
    let strength = |frequency: f32| {
        let k = 2.0 * (2.0 * PI * frequency / rate).cos();
        let (mut a, mut b) = (0.0f32, 0.0f32);
        for x in &windowed {
            (a, b) = (x + k * a - b, a);
        }
        (a * a + b * b - k * a * b).max(0.0).sqrt() * 4.0 / WINDOW as f32
    };
    let edge = |i: usize| 45.0 * (14000.0f32 / 45.0).powf(i as f32 / BANDS as f32);
    (0..BANDS).map(|i| {
        let (low, high) = (edge(i), edge(i + 1).min(rate * 0.45));
        let peak = (0..4).map(|n| strength(low + (high - low) * n as f32 / 4.0)).fold(0.0, f32::max);
        // High notes carry less energy, so they are raised a little to stay visible.
        let db = 20.0 * peak.max(1e-6).log10() + 12.0 * i as f32 / BANDS as f32;
        ((db + 55.0) / 50.0).clamp(0.0, 1.0)
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;

    #[test]
    fn tone_raises_its_own_band() {
        let shared = Shared::default();
        let tone: Vec<f32> = (0..8192).map(|i| 0.5 * (2.0 * PI * 1000.0 * i as f32 / 44100.0).sin()).collect();
        assert_eq!(Tap::new(SamplesBuffer::new(1, 44100, tone), shared.clone()).count(), 8192);
        let levels = levels(&shared);
        let loudest = (0..BANDS).max_by(|a, b| levels[*a].total_cmp(&levels[*b])).unwrap();
        assert!((16..=18).contains(&loudest), "{loudest}");
        assert!(levels[2] < 0.3);
    }
}
