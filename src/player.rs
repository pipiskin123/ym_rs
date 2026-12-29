use crate::{eq::{Equalizer, Gains}, spectrum};
use rodio::{mixer::Mixer, Decoder, OutputStreamBuilder, Sink};
use std::{io::Cursor, sync::{mpsc, Mutex}, thread, time::Duration};

pub struct Player {
    output: Mixer,
    sink: Mutex<Option<Sink>>,
    volume: Mutex<f32>,
    pub gains: Gains,
    heard: spectrum::Shared,
}

impl Player {
    pub fn new() -> Result<Self, String> {
        // The audio stream cannot move between threads, so one thread owns it.
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || match OutputStreamBuilder::open_default_stream() {
            Ok(stream) => {
                let _ = tx.send(Ok(stream.mixer().clone()));
                loop {
                    thread::park();
                }
            }
            Err(e) => {
                let _ = tx.send(Err(e.to_string()));
            }
        });
        let output = rx.recv().map_err(|e| e.to_string())??;
        Ok(Self { output, sink: Mutex::new(None), volume: Mutex::new(0.8), gains: Gains::default(), heard: Default::default() })
    }

    pub fn play(&self, data: Vec<u8>) -> Result<(), String> {
        // The length and the seekable flag are required: without them M4A does not open.
        let length = data.len() as u64;
        let decoder = Decoder::builder()
            .with_data(Cursor::new(data))
            .with_byte_len(length)
            .with_seekable(true)
            .build()
            .map_err(|e| e.to_string())?;
        let sink = Sink::connect_new(&self.output);
        sink.set_volume(*self.volume.lock().unwrap());
        sink.append(spectrum::Tap::new(Equalizer::new(decoder, self.gains.clone()), self.heard.clone()));
        *self.sink.lock().unwrap() = Some(sink);
        // Playback works without it, only not for long in the background.
        #[cfg(target_os = "android")]
        let _ = crate::mobile::call("keepAlive", serde_json::json!({}));
        Ok(())
    }

    pub fn toggle(&self) {
        if let Some(s) = self.sink.lock().unwrap().as_ref() {
            if s.is_paused() { s.play() } else { s.pause() }
        }
    }

    pub fn seek(&self, seconds: f64) -> Result<(), String> {
        match self.sink.lock().unwrap().as_ref() {
            Some(s) => s.try_seek(Duration::from_secs_f64(seconds.max(0.0))).map_err(|e| e.to_string()),
            None => Ok(()),
        }
    }

    pub fn set_volume(&self, volume: f32) {
        let volume = volume.clamp(0.0, 1.0);
        *self.volume.lock().unwrap() = volume;
        if let Some(s) = self.sink.lock().unwrap().as_ref() {
            s.set_volume(volume);
        }
    }

    pub fn levels(&self) -> Vec<f32> {
        spectrum::levels(&self.heard)
    }

    /// (position in seconds, paused, finished)
    pub fn status(&self) -> (f64, bool, bool) {
        match self.sink.lock().unwrap().as_ref() {
            Some(s) => (s.get_pos().as_secs_f64(), s.is_paused(), s.empty()),
            None => (0.0, true, false),
        }
    }
}
