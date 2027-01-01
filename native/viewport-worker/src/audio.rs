//! Sound of the remote machine, handed on as plain PCM.

use std::borrow::Cow;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use ironrdp_client::config::ConfigBuilder;
use ironrdp_rdpdr::{NoopRdpdrBackend, Rdpdr};
use ironrdp_rdpsnd::client::{DVC_CHANNEL_NAME, Rdpsnd, RdpsndClientHandler, RdpsndDvcState};
use ironrdp_rdpsnd::codec::AudioDecoder;
use ironrdp_rdpsnd::pdu::{AudioFormat, AudioFormatFlags, PitchPdu, VolumePdu, WaveFormat};
use serde::Serialize;

use crate::proto::{AUDIO, Lane, Out};

/// How far sound came, for the statistics.
#[derive(Serialize, Clone, Debug, Default)]
pub struct Report {
    /// `none`: the machine offered no sound. `no_format`: nothing it offered
    /// can be played. `agreed`: it may send.
    state: State,
    channel: &'static str,
    /// The codecs the machine offered.
    offered: Vec<String>,
    /// What came last, or the first choice while nothing came.
    codec: String,
    rate: u32,
    channels: u16,
    blocks: u64,
    /// Blocks that arrived and gave no samples.
    undecoded: u64,
}

#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "snake_case")]
enum State {
    #[default]
    None,
    NoFormat,
    Agreed,
}

/// The sound of one session, whatever channel the machine sends it on.
#[derive(Clone, Debug)]
pub struct Sound(Arc<Mutex<Shared>>);

#[derive(Debug)]
struct Shared {
    out: Out,
    low_bandwidth: bool,
    /// The dynamic channel plays. A machine that sends on both is heard once.
    dynamic: bool,
    report: Report,
    /// The last agreement each channel logged, and the lines left for the
    /// session: the machine decides how often it agrees anew.
    logged: Vec<(&'static str, String)>,
    lines: u8,
}

const MAX_LINES: u8 = 20;

impl Shared {
    fn may_log(&mut self) -> bool {
        let may = self.lines < MAX_LINES;
        self.lines += u8::from(may);
        may
    }

    /// Whether this agreement says something new.
    fn news(&mut self, channel: &'static str, result: String) -> bool {
        match self.logged.iter_mut().find(|(of, _)| *of == channel) {
            Some((_, last)) if *last == result => return false,
            Some((_, last)) => *last = result,
            None => self.logged.push((channel, result)),
        }
        self.may_log()
    }
}

impl Sound {
    pub fn new(out: Out, low_bandwidth: bool) -> Self {
        let report = Report::default();
        let shared = Shared { out, low_bandwidth, dynamic: false, report, logged: Vec::new(), lines: 0 };
        Self(Arc::new(Mutex::new(shared)))
    }

    pub fn report(&self) -> Report {
        self.lock().report.clone()
    }

    fn lock(&self) -> MutexGuard<'_, Shared> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn channel(&self, name: &'static str) -> Box<Channel> {
        Box::new(Channel { sound: self.clone(), name, decoder: None, warned: AtomicBool::new(false) })
    }

    /// Registers what a machine needs to send sound. Windows 8 and later try the
    /// dynamic channel first (MS-RDPEA, appendix A, note 11).
    pub fn attach(&self, b: ConfigBuilder, client_name: String) -> ConfigBuilder {
        let fixed = self.clone();
        let dynamic = RdpsndDvcState::new(self.channel(DVC_CHANNEL_NAME));
        let lossy = dynamic.clone();
        b.with_static_channel(move |_| Some(Rdpsnd::new(fixed.channel("rdpsnd"))))
            // Without this channel Windows sends nothing on rdpsnd (MS-RDPEA,
            // appendix A, note 1). It announces no device.
            .with_static_channel(move |_| Some(Rdpdr::new(Box::new(NoopRdpdrBackend), client_name.clone())))
            .with_dvc(move |_| Some(dynamic.channel()))
            .with_dvc(move |_| Some(lossy.lossy_channel()))
    }
}

/// One channel as IronRDP sees it.
#[derive(Debug)]
struct Channel {
    sound: Sound,
    name: &'static str,
    decoder: Option<(AudioFormat, AudioDecoder)>,
    /// A block of this agreement could not be decoded, and the log says so.
    warned: AtomicBool,
}

impl Channel {
    fn is_dynamic(&self) -> bool {
        self.name == DVC_CHANNEL_NAME
    }

    /// Nothing when the block cannot be decoded.
    fn decode<'a>(&mut self, format: &AudioFormat, data: Cow<'a, [u8]>) -> Option<Cow<'a, [u8]>> {
        if is_pcm16(format) {
            return Some(data);
        }
        if self.decoder.as_ref().is_none_or(|(of, _)| of != format) {
            self.decoder = Some((format.clone(), AudioDecoder::new(format).ok()?));
        }
        let mut samples = Vec::new();
        if let Err(error) = self.decoder.as_mut()?.1.decode(&data, &mut samples) {
            tracing::debug!(%error, "sound that cannot be decoded");
        }
        Some(samples.iter().flat_map(|s| s.to_le_bytes()).collect::<Vec<u8>>().into())
    }
}

fn is_pcm16(f: &AudioFormat) -> bool {
    f.format == WaveFormat::PCM && f.bits_per_sample == 16
}

/// The formats to agree to, best first. PCM comes as it is; the small old codecs
/// are for a machine that offers no PCM. AAC and Opus have no decoder here.
fn choose(offered: &[AudioFormat], low_bandwidth: bool) -> Vec<AudioFormat> {
    let fits = |f: &&AudioFormat| (1..=2).contains(&f.n_channels) && (8_000..=48_000).contains(&f.n_samples_per_sec);
    let mut pcm: Vec<_> =
        offered.iter().filter(fits).filter(|f| is_pcm16(f) && f.n_samples_per_sec >= 11_025).cloned().collect();
    if pcm.is_empty() {
        return offered.iter().filter(fits).filter(|f| AudioDecoder::supports(f)).cloned().collect();
    }
    pcm.sort_by_key(|f| std::cmp::Reverse(f.n_samples_per_sec * u32::from(f.n_channels)));
    if low_bandwidth {
        pcm.reverse();
    }
    pcm
}

fn codec(f: &AudioFormat) -> String {
    match f.format {
        WaveFormat::PCM => "PCM",
        WaveFormat::ADPCM => "MS ADPCM",
        WaveFormat::DVI_ADPCM => "IMA ADPCM",
        WaveFormat::ALAW => "A-law",
        WaveFormat::MULAW => "µ-law",
        WaveFormat::GSM610 => "GSM",
        WaveFormat::MSG723 => "G.723",
        WaveFormat::MPEGLAYER3 => "MP3",
        WaveFormat::AAC_MS => "AAC",
        WaveFormat::OPUS => "Opus",
        other => return format!("codec {other:?}"),
    }
    .to_owned()
}

/// For the log, one codec after the other: `PCM 44100/2 22050/1, AAC 44100/2`.
fn list(formats: &[AudioFormat]) -> String {
    let mut seen = Vec::new();
    let mut codecs: Vec<(String, String)> = Vec::new();
    for f in formats {
        let entry = (codec(f), format!(" {}/{}", f.n_samples_per_sec, f.n_channels));
        if seen.len() == 30 || seen.contains(&entry) {
            continue;
        }
        seen.push(entry.clone());
        match codecs.iter_mut().find(|(name, _)| *name == entry.0) {
            Some((_, rates)) => rates.push_str(&entry.1),
            None => codecs.push(entry),
        }
    }
    codecs.into_iter().map(|(name, rates)| name + &rates).collect::<Vec<_>>().join(", ")
}

impl Report {
    fn set_format(&mut self, f: &AudioFormat) {
        (self.codec, self.rate, self.channels) = (codec(f), f.n_samples_per_sec, f.n_channels);
    }
}

impl RdpsndClientHandler for Channel {
    fn get_flags(&self) -> AudioFormatFlags {
        AudioFormatFlags::ALIVE
    }

    fn get_formats(&self) -> &[AudioFormat] {
        &[]
    }

    fn choose_formats(&self, offered: &[AudioFormat]) -> Vec<AudioFormat> {
        let mut shared = self.sound.lock();
        let chosen = choose(offered, shared.low_bandwidth);
        let (chosen_list, offered_list) = (list(&chosen), list(offered));
        if shared.news(self.name, format!("{chosen_list}; {offered_list}")) {
            tracing::info!(channel = self.name, chosen = %chosen_list, offered = %offered_list, "sound");
        }
        self.warned.store(false, Ordering::Relaxed);
        let mut codecs: Vec<_> = Vec::new();
        for name in offered.iter().map(codec) {
            if !codecs.contains(&name) && codecs.len() < 16 {
                codecs.push(name);
            }
        }
        let report = &mut shared.report;
        report.channel = self.name;
        report.offered = codecs;
        report.state = if chosen.is_empty() { State::NoFormat } else { State::Agreed };
        if let Some(first) = chosen.first() {
            report.set_format(first);
        }
        chosen
    }

    fn wave(&mut self, format: &AudioFormat, _ts: u32, data: Cow<'_, [u8]>) {
        let sound = self.sound.clone();
        let mut shared = sound.lock();
        if self.is_dynamic() {
            shared.dynamic = true;
        } else if shared.dynamic {
            return;
        }
        if data.is_empty() {
            return;
        }
        let Some(data) = self.decode(format, data).filter(|d| !d.is_empty()) else {
            shared.report.undecoded += 1;
            shared.report.channel = self.name;
            shared.report.set_format(format);
            if !self.warned.swap(true, Ordering::Relaxed) && shared.may_log() {
                tracing::warn!(channel = self.name, codec = %codec(format), "sound that cannot be decoded");
            }
            return;
        };
        let report = &mut shared.report;
        report.state = State::Agreed;
        report.channel = self.name;
        report.set_format(format);
        report.blocks += 1;
        // Rate, channels, one spare byte to keep the samples aligned, samples.
        let mut body = Vec::with_capacity(8 + data.len());
        body.extend_from_slice(&format.n_samples_per_sec.to_le_bytes());
        body.extend_from_slice(&format.n_channels.to_le_bytes());
        body.extend_from_slice(&[0, 0]);
        body.extend_from_slice(&data);
        shared.out.send(Lane::Audio, AUDIO, body);
    }

    fn set_volume(&mut self, _: VolumePdu) {}
    fn set_pitch(&mut self, _: PitchPdu) {}

    fn close(&mut self) {
        self.decoder = None;
        if self.is_dynamic() {
            self.sound.lock().dynamic = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use ironrdp_client::__test_build_connector;
    use ironrdp_connector::{AudioPlaybackMode, ClientConnector};
    use ironrdp_core::impl_as_any;
    use ironrdp_dvc::pdu::CreationStatus;
    use ironrdp_dvc::{DrdynvcServer, DvcMessage, DvcProcessor, DvcServerProcessor, encode_dvc_messages};
    use ironrdp_pdu::PduResult;
    use ironrdp_pdu::gcc::ChannelName;
    use ironrdp_rdpdr::pdu::RdpdrPdu;
    use ironrdp_rdpdr::pdu::efs::{VersionAndIdPdu, VersionAndIdPduKind};
    use ironrdp_rdpsnd::codec::{AudioEncoder, alaw_format, gsm610_format, ms_adpcm_format};
    use ironrdp_rdpsnd::server::{NegotiatedFormat, RdpsndDvcServer, RdpsndError, RdpsndServer, RdpsndServerHandler};
    use ironrdp_svc::{ChannelFlags, StaticChannelSet, StaticVirtualChannel, SvcMessage};

    use super::*;
    use crate::session::tests::config;

    const DRDYNVC: ChannelName = ChannelName::from_static(b"drdynvc\0");
    const RDPSND: ChannelName = ChannelName::from_static(b"rdpsnd\0\0");
    const RDPDR: ChannelName = ChannelName::from_static(b"rdpdr\0\0\0");

    fn format(format: WaveFormat, rate: u32, channels: u16) -> AudioFormat {
        AudioFormat {
            format,
            n_channels: channels,
            n_samples_per_sec: rate,
            n_avg_bytes_per_sec: rate * u32::from(channels) * 2,
            n_block_align: channels * 2,
            bits_per_sample: 16,
            data: None,
        }
    }

    fn pcm(rate: u32, channels: u16) -> AudioFormat {
        format(WaveFormat::PCM, rate, channels)
    }

    fn aac() -> AudioFormat {
        format(WaveFormat::AAC_MS, 44_100, 2)
    }

    #[derive(Debug)]
    struct Offer(Vec<AudioFormat>);

    impl RdpsndServerHandler for Offer {
        fn get_formats(&self) -> &[AudioFormat] {
            &self.0
        }
        fn choose_format<'a>(&mut self, common: &'a [NegotiatedFormat]) -> Option<&'a NegotiatedFormat> {
            common.first()
        }
        fn start(&mut self, _: &NegotiatedFormat) -> Result<(), Box<dyn RdpsndError>> {
            Ok(())
        }
        fn stop(&mut self) {}
    }

    /// Leaves the test a hold of the channel that the server owns.
    #[derive(Debug, Clone)]
    struct Shared(Arc<Mutex<RdpsndDvcServer>>);
    impl_as_any!(Shared);

    impl DvcProcessor for Shared {
        fn channel_name(&self) -> &str {
            RdpsndDvcServer::NAME
        }
        fn start(&mut self, id: u32) -> PduResult<Vec<DvcMessage>> {
            self.0.lock().unwrap().start(id)
        }
        fn process(&mut self, id: u32, payload: &[u8]) -> PduResult<Vec<DvcMessage>> {
            self.0.lock().unwrap().process(id, payload)
        }
        fn close(&mut self, id: u32) {
            self.0.lock().unwrap().close(id);
        }
    }

    impl DvcServerProcessor for Shared {
        fn creation_failed(&mut self, id: u32, status: CreationStatus) {
            self.0.lock().unwrap().creation_failed(id, status);
        }
    }

    /// A machine that talks to the channels of a real configuration of the worker.
    struct Machine {
        channels: StaticChannelSet,
        dynamic: Shared,
        client: ClientConnector,
        sound: Sound,
    }

    fn named<'a>(set: &'a mut StaticChannelSet, name: &ChannelName) -> Option<&'a mut StaticVirtualChannel> {
        set.iter_mut().map(|(_, c, _)| c).find(|c| c.channel_name() == *name)
    }

    impl Machine {
        fn new(audio: &str, dynamic: Vec<AudioFormat>, fixed: Option<Vec<AudioFormat>>) -> Self {
            let (config, sound) = config(audio);
            let client = __test_build_connector(&config, None).unwrap();
            let (_, dvc) = RdpsndServer::new_dynamic(Box::new(Offer(dynamic)));
            let dynamic = Shared(Arc::new(Mutex::new(dvc)));
            let mut channels = StaticChannelSet::new();
            channels.insert(DrdynvcServer::new().with_dynamic_channel(dynamic.clone()));
            if let Some(formats) = fixed {
                channels.insert(RdpsndServer::new(Box::new(Offer(formats))));
            }
            let mut machine = Self { channels, dynamic, client, sound };
            for name in [DRDYNVC, RDPSND] {
                if let Some(channel) = named(&mut machine.channels, &name) {
                    let first = channel.start().unwrap();
                    machine.send(name, first);
                }
            }
            machine
        }

        /// Hands messages over, and the answers back, until nobody has more to say.
        fn send(&mut self, name: ChannelName, messages: Vec<SvcMessage>) {
            let mut queue = VecDeque::from([(true, messages)]);
            while let Some((to_client, messages)) = queue.pop_front() {
                let set = if to_client { &mut self.client.static_channels } else { &mut self.channels };
                let Some(channel) = named(set, &name) else { continue };
                for chunk in StaticVirtualChannel::chunkify(messages).unwrap() {
                    let answers = channel.process(chunk.filled()).unwrap();
                    if !answers.is_empty() {
                        queue.push_back((!to_client, answers));
                    }
                }
            }
        }

        fn play_dynamic(&mut self, data: Vec<u8>) {
            let wave = self.dynamic.0.lock().unwrap().wave(data, 0).unwrap();
            let drdynvc = named(&mut self.channels, &DRDYNVC).unwrap();
            let id =
                drdynvc.channel_processor_downcast_ref::<DrdynvcServer>().unwrap().get_channel_id_by_type::<Shared>();
            let wave = encode_dvc_messages(id.unwrap(), wave, ChannelFlags::SHOW_PROTOCOL).unwrap();
            self.send(DRDYNVC, wave);
        }

        fn play_static(&mut self, data: Vec<u8>) {
            let channel = named(&mut self.channels, &RDPSND).unwrap();
            let wave = channel.channel_processor_downcast_mut::<RdpsndServer>().unwrap().wave(data, 0).unwrap();
            self.send(RDPSND, wave.into());
        }

        fn heard(&self) -> Vec<Vec<u8>> {
            self.sound.lock().out.waiting(Lane::Audio)
        }
    }

    #[test]
    fn offers_channels_only_when_sound_is_played_here() {
        for (audio, mode) in [
            ("local", AudioPlaybackMode::Client),
            ("remote", AudioPlaybackMode::Server),
            ("off", AudioPlaybackMode::Disabled),
        ] {
            let mut machine = Machine::new(audio, vec![pcm(44_100, 2)], None);
            let on = audio == "local";
            for name in [RDPSND, RDPDR] {
                assert_eq!(named(&mut machine.client.static_channels, &name).is_some(), on, "{audio}");
            }
            assert_eq!(machine.dynamic.0.lock().unwrap().is_ready(), on, "{audio}");
            assert_eq!(machine.client.config.audio_playback_mode(), mode, "{audio}");
        }
    }

    #[test]
    fn announces_no_device() {
        let mut machine = Machine::new("local", vec![], None);
        let rdpdr = named(&mut machine.client.static_channels, &RDPDR).unwrap();
        let mut answers = Vec::new();
        for pdu in [
            RdpdrPdu::VersionAndIdPdu(VersionAndIdPdu {
                version_major: 1,
                version_minor: 12,
                client_id: 7,
                kind: VersionAndIdPduKind::ServerAnnounceRequest,
            }),
            RdpdrPdu::VersionAndIdPdu(VersionAndIdPdu {
                version_major: 1,
                version_minor: 12,
                client_id: 7,
                kind: VersionAndIdPduKind::ServerClientIdConfirm,
            }),
            RdpdrPdu::UserLoggedon,
        ] {
            for chunk in StaticVirtualChannel::chunkify(vec![SvcMessage::from(pdu)]).unwrap() {
                answers.extend(rdpdr.process(chunk.filled()).unwrap());
            }
        }
        // "rDAD" is the list of devices (MS-RDPEFS 2.2.2.9), with its length behind.
        let lists: Vec<_> = answers
            .iter()
            .map(|a| a.encode_unframed_pdu().unwrap())
            .filter(|a| a.starts_with(b"rDAD"))
            .map(|a| a[4..].to_vec())
            .collect();
        assert!(!lists.is_empty());
        assert!(lists.iter().all(|l| l == &[0, 0, 0, 0]), "{lists:?}");
    }

    #[test]
    fn plays_a_machine_that_uses_only_the_dynamic_channel() {
        let mut machine = Machine::new("local", vec![aac(), pcm(44_100, 2)], None);
        machine.play_dynamic(vec![1, 2, 3, 4, 5, 6, 7, 8]);
        let mut message = 44_100u32.to_le_bytes().to_vec();
        message.extend([2, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(machine.heard(), [message]);
        let report = serde_json::to_value(machine.sound.report()).unwrap();
        assert_eq!(
            report,
            serde_json::json!({
                "state": "agreed", "channel": "AUDIO_PLAYBACK_DVC", "offered": ["AAC", "PCM"],
                "codec": "PCM", "rate": 44_100, "channels": 2, "blocks": 1, "undecoded": 0,
            })
        );
    }

    #[test]
    fn plays_a_machine_that_uses_both_channels_once() {
        let mut machine = Machine::new("local", vec![pcm(44_100, 2)], Some(vec![pcm(44_100, 2)]));
        machine.play_static(vec![1; 8]);
        assert_eq!(machine.heard().len(), 1);
        for _ in 0..3 {
            machine.play_dynamic(vec![2; 8]);
            machine.play_static(vec![1; 8]);
        }
        let heard = machine.heard();
        assert_eq!(heard.len(), 4);
        assert!(heard[1..].iter().all(|m| m.ends_with(&[2; 8])));
        // Without the dynamic channel the other one is heard again.
        let close = machine.dynamic.0.lock().unwrap().close_pdu().unwrap();
        let drdynvc = named(&mut machine.channels, &DRDYNVC).unwrap();
        let id = drdynvc.channel_processor_downcast_ref::<DrdynvcServer>().unwrap().get_channel_id_by_type::<Shared>();
        let close = encode_dvc_messages(id.unwrap(), close, ChannelFlags::SHOW_PROTOCOL).unwrap();
        machine.send(DRDYNVC, close);
        machine.play_static(vec![1; 8]);
        assert_eq!(machine.heard().len(), 5);
    }

    #[test]
    fn decodes_the_old_codecs_when_no_pcm_is_offered() {
        let adpcm = ms_adpcm_format(2, 44_100, 2048);
        let mut machine = Machine::new("local", vec![aac(), adpcm.clone(), alaw_format(2, 22_050)], None);
        let tone: Vec<i16> =
            (0..44_100).flat_map(|i| [(f64::from(i) * 0.0627).sin() * 12_000.0; 2]).map(|s| s as i16).collect();
        let mut encoded = Vec::new();
        AudioEncoder::new(&adpcm).unwrap().encode(&tone, &mut encoded);
        machine.play_dynamic(encoded);
        let heard = machine.heard();
        let played: Vec<_> = heard[0][8..].as_chunks().0.iter().map(|b| i16::from_le_bytes(*b)).collect();
        assert!(played.len() > 80_000);
        assert!(played.iter().zip(&tone).all(|(a, b)| (i32::from(*a) - i32::from(*b)).abs() < 1500));
        assert_eq!(machine.sound.report().codec, "MS ADPCM");
    }

    #[test]
    fn counts_the_blocks_it_cannot_decode() {
        let adpcm = ms_adpcm_format(2, 44_100, 2048);
        let mut machine = Machine::new("local", vec![adpcm], None);
        for _ in 0..3 {
            machine.play_dynamic(vec![0xff; 5]);
        }
        assert!(machine.heard().is_empty());
        let report = machine.sound.report();
        assert_eq!((report.blocks, report.undecoded, report.codec.as_str()), (0, 3, "MS ADPCM"));
        // One warning for the agreement.
        assert_eq!(machine.sound.lock().lines, 2);
    }

    #[test]
    fn logs_an_agreement_only_when_it_is_news_and_not_without_end() {
        let sound = config("local").1;
        let channel = sound.channel("rdpsnd");
        for _ in 0..3 {
            channel.choose_formats(&[pcm(44_100, 2)]);
        }
        assert_eq!(sound.lock().lines, 1);
        for i in 0..100 {
            channel.choose_formats(&[pcm(22_050 + i, 2)]);
        }
        assert_eq!(sound.lock().lines, MAX_LINES);
    }

    #[test]
    fn says_what_was_offered_when_nothing_fits() {
        let machine = Machine::new("local", vec![aac()], None);
        let report = machine.sound.report();
        assert_eq!(report.state, State::NoFormat);
        assert_eq!(report.offered, ["AAC"]);
        assert_eq!(config("local").1.report().state, State::None);
    }

    #[test]
    fn prefers_pcm_and_the_line_decides_the_order() {
        let gsm = gsm610_format(44_100);
        let offered = [pcm(22_050, 1), gsm.clone(), pcm(96_000, 2), pcm(44_100, 2), pcm(48_000, 6), pcm(48_000, 2)];
        assert_eq!(choose(&offered, false), [pcm(48_000, 2), pcm(44_100, 2), pcm(22_050, 1)]);
        assert_eq!(choose(&offered, true), [pcm(22_050, 1), pcm(44_100, 2), pcm(48_000, 2)]);
        assert_eq!(choose(&[aac(), gsm.clone()], false), [gsm]);
        assert_eq!(
            list(&[aac(), pcm(44_100, 2), aac(), gsm610_format(8_000), pcm(22_050, 1)]),
            "AAC 44100/2, PCM 44100/2 22050/1, GSM 8000/1"
        );
        let many: Vec<_> = (0..500).map(|i| pcm(44_100 + i, 2)).collect();
        assert!(list(&many).len() < 400);
    }
}
