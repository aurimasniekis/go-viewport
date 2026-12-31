//! Sound of the remote machine, handed on as plain PCM.

use std::borrow::Cow;

use ironrdp_rdpsnd::client::RdpsndClientHandler;
use ironrdp_rdpsnd::pdu::{AudioFormat, AudioFormatFlags, PitchPdu, VolumePdu, WaveFormat};

use crate::proto::{AUDIO, Lane, Out};

#[derive(Debug)]
pub struct Sound {
    out: Out,
    formats: Vec<AudioFormat>,
}

fn pcm(rate: u32, channels: u16) -> AudioFormat {
    AudioFormat {
        format: WaveFormat::PCM,
        n_channels: channels,
        n_samples_per_sec: rate,
        n_avg_bytes_per_sec: rate * u32::from(channels) * 2,
        n_block_align: channels * 2,
        bits_per_sample: 16,
        data: None,
    }
}

impl Sound {
    pub fn new(out: Out, low_bandwidth: bool) -> Self {
        let mut formats = vec![pcm(48_000, 2), pcm(44_100, 2), pcm(22_050, 2), pcm(22_050, 1), pcm(11_025, 1)];
        if low_bandwidth {
            formats.reverse();
        }
        Self { out, formats }
    }
}

impl RdpsndClientHandler for Sound {
    fn get_flags(&self) -> AudioFormatFlags {
        AudioFormatFlags::ALIVE
    }

    fn get_formats(&self) -> &[AudioFormat] {
        &self.formats
    }

    fn wave(&mut self, format: &AudioFormat, _ts: u32, data: Cow<'_, [u8]>) {
        // Rate, channels, one spare byte to keep the samples aligned, samples.
        let mut body = Vec::with_capacity(8 + data.len());
        body.extend_from_slice(&format.n_samples_per_sec.to_le_bytes());
        body.extend_from_slice(&format.n_channels.to_le_bytes());
        body.extend_from_slice(&[0, 0]);
        body.extend_from_slice(&data);
        self.out.send(Lane::Audio, AUDIO, body);
    }

    fn set_volume(&mut self, _: VolumePdu) {}
    fn set_pitch(&mut self, _: PitchPdu) {}
    fn close(&mut self) {}
}
