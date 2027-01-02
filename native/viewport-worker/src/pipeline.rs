//! Stands in front of IronRDP's graphics pipeline and passes H.264 on.
//!
//! A machine that sends its desktop as H.264 has done the work already. When the
//! browser can decode it, the pictures go there as they came. IronRDP's pipeline
//! gets everything else, and from here the pixels go straight to the screen.
//!
//! Pictures that were passed on are kept back to the last key picture. When
//! their pixels are needed after all, they are decoded then: for a browser that
//! comes back, for one that cannot decode them, or for a line that is too slow.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use ironrdp_client::h264::H264DecoderFactory;
use ironrdp_client::rdp::{RdpInputEvent, RdpInputSender};
use ironrdp_core::{AsAny, decode, encode_vec};
use ironrdp_dvc::{DvcClientProcessor, DvcMessage, DvcProcessor};
use ironrdp_egfx::annex_b::{AccessUnit, ParameterSets};
use ironrdp_egfx::client::{GraphicsPipelineClient, GraphicsPipelineHandler};
use ironrdp_egfx::pdu::{
    Avc420BitmapStream, Avc420Region, Codec1Type, EndFramePdu, GfxPdu, PixelFormat, StartFramePdu, Timestamp,
    WireToSurface1Pdu, avc_to_annex_b, encode_avc420_bitmap_stream, is_avc_format,
};
use ironrdp_graphics::progressive::{TileExecutor, TileJob};
use ironrdp_graphics::zgfx;
use ironrdp_pdu::geometry::ExclusiveRectangle;
use ironrdp_pdu::{PduResult, pdu_other_err};
use rayon::prelude::*;

use crate::mask::Area;
use crate::proto::Out;
use crate::screen::Screen;
use crate::sps::tell_browsers;

/// What is kept back at most. Above it the oldest pictures are decoded.
const MAX_KEPT: usize = 24 << 20;
const MAX_PICTURES: usize = 300;
/// The same when no browser can start with them anyway.
const MAX_LOOSE: usize = 60;
/// How many are decoded with each frame then, so that none of them waits long.
const AT_ONCE: usize = 3;
/// A picture without an answer for this long means that the line is too slow.
const TOO_LATE: Duration = Duration::from_secs(2);
/// A browser that came back says within this time that it decodes H.264.
const TO_SAY: Duration = Duration::from_secs(1);
const FIRST_BREAK: Duration = Duration::from_secs(10);
const LONGEST_BREAK: Duration = Duration::from_secs(300);
/// After this many streams that could not be passed on, none is tried again.
const MAX_STRIKES: u8 = 3;
/// A frame of ours and not of the machine. Nobody is told about it.
const OWN_FRAME: u32 = u32::MAX;

/// Commands of MS-RDPEGFX that matter here.
mod cmd {
    pub const WIRE_1: u16 = 0x01;
    pub const WIRE_2: u16 = 0x02;
    pub const SOLID_FILL: u16 = 0x04;
    pub const SURFACE_TO_SURFACE: u16 = 0x05;
    pub const SURFACE_TO_CACHE: u16 = 0x06;
    pub const CACHE_TO_SURFACE: u16 = 0x07;
    pub const CREATE_SURFACE: u16 = 0x09;
    pub const DELETE_SURFACE: u16 = 0x0a;
    pub const START_FRAME: u16 = 0x0b;
    pub const END_FRAME: u16 = 0x0c;
    pub const RESET_GRAPHICS: u16 = 0x0e;
    pub const MAP_TO_OUTPUT: u16 = 0x0f;
    pub const CAPS_CONFIRM: u16 = 0x13;
    pub const MAP_TO_WINDOW: u16 = 0x15;
    pub const MAP_TO_SCALED_OUTPUT: u16 = 0x17;
    pub const MAP_TO_SCALED_WINDOW: u16 = 0x18;
}

struct Quiet;
impl GraphicsPipelineHandler for Quiet {}

struct Workers;
impl TileExecutor for Workers {
    fn run(&self, jobs: &mut [TileJob<'_>]) {
        if jobs.len() < 32 {
            jobs.iter_mut().for_each(TileJob::run);
        } else {
            jobs.par_iter_mut().for_each(TileJob::run);
        }
    }
}

fn client() -> GraphicsPipelineClient {
    let decoders = H264DecoderFactory::platform_default();
    let first = decoders.as_ref().map(H264DecoderFactory::create_in_background);
    let client = GraphicsPipelineClient::new(Box::new(Quiet), first).with_progressive_tile_executor(Box::new(Workers));
    match decoders {
        Some(decoders) => client.with_h264_decoder_factory(Box::new(move || decoders.create())),
        None => client,
    }
}

/// The dynamic channel. IronRDP's session looks for its own pipeline to learn
/// that a new size of the desktop is complete, so it finds one that hears of
/// nothing else.
pub struct Pipeline {
    session: GraphicsPipelineClient,
    graphics: Arc<Mutex<Graphics>>,
}

impl Pipeline {
    pub fn new(graphics: Arc<Mutex<Graphics>>) -> Self {
        Self { session: GraphicsPipelineClient::new(Box::new(Quiet), None), graphics }
    }
}

impl AsAny for Pipeline {
    fn as_any(&self) -> &dyn std::any::Any {
        &self.session
    }
    fn as_any_mut(&mut self) -> &mut dyn std::any::Any {
        &mut self.session
    }
}

impl DvcClientProcessor for Pipeline {}

impl DvcProcessor for Pipeline {
    fn channel_name(&self) -> &str {
        ironrdp_egfx::CHANNEL_NAME
    }

    fn start(&mut self, channel: u32) -> PduResult<Vec<DvcMessage>> {
        self.session.start(channel)?;
        self.graphics.lock().unwrap().start(channel)
    }

    fn process(&mut self, channel: u32, payload: &[u8]) -> PduResult<Vec<DvcMessage>> {
        let mut graphics = self.graphics.lock().unwrap();
        let answers = graphics.process(payload)?;
        let sizes = std::mem::take(&mut graphics.sizes);
        drop(graphics);
        if !sizes.is_empty() {
            self.session.process(channel, &zgfx::wrap_uncompressed(&sizes))?;
        }
        Ok(answers)
    }

    fn close(&mut self, channel: u32) {
        self.session.close(channel);
        self.graphics.lock().unwrap().close(channel);
    }
}

struct Surface {
    width: u16,
    height: u16,
    /// Its pixels are those of the desktop, one to one.
    plain: bool,
}

struct Picture {
    data: Vec<u8>,
    /// Of a key picture.
    codec: Option<String>,
    bounds: ExclusiveRectangle,
}

/// H.264 that IronRDP has not seen.
struct Stream {
    surface: u16,
    format: PixelFormat,
    /// Since the last key picture, or since they were decoded.
    kept: Vec<Picture>,
    bytes: usize,
    /// The browser gets them. Otherwise nobody looks at the moment.
    sending: bool,
    /// What is kept begins with a key picture, so a browser can start with it.
    whole: bool,
    /// The machine started the desktop anew. This was shown as video before.
    reset: Option<Vec<Area>>,
}

pub struct Graphics {
    real: GraphicsPipelineClient,
    channel: u32,
    screen: Arc<Screen>,
    out: Out,
    input: Arc<OnceLock<RdpInputSender>>,
    unzip: zgfx::Decompressor,
    /// Commands on their way to `real`.
    batch: Vec<u8>,
    answers: Vec<DvcMessage>,
    /// Commands for the session: what was negotiated and new sizes.
    sizes: Vec<u8>,
    surfaces: HashMap<u16, Surface>,
    sets: (u16, ParameterSets),
    stream: Option<Stream>,
    /// The start of the frame that is being received, and its number.
    frame: Option<(Vec<u8>, u32)>,
    /// `real` painted something in this frame that is not on the screen yet.
    painted: bool,
    /// Answers that wait, so that the machine waits for the browser.
    acks: VecDeque<DvcMessage>,
    visible: bool,
    /// The browser decodes H.264.
    decodes: bool,
    /// A browser came back and has not said yet whether it does.
    asked: Option<Instant>,
    /// The quality allows to pass it on.
    allowed: bool,
    strikes: u8,
    again: Option<Instant>,
    pause: Duration,
}

impl Graphics {
    pub fn new(screen: Arc<Screen>, out: Out, input: Arc<OnceLock<RdpInputSender>>, allowed: bool) -> Self {
        Self {
            real: client(),
            channel: 0,
            screen,
            out,
            input,
            unzip: zgfx::Decompressor::new(),
            batch: Vec::new(),
            answers: Vec::new(),
            sizes: Vec::new(),
            surfaces: HashMap::new(),
            sets: Default::default(),
            stream: None,
            frame: None,
            painted: false,
            acks: VecDeque::new(),
            visible: true,
            decodes: false,
            asked: None,
            allowed,
            strikes: 0,
            again: None,
            pause: FIRST_BREAK,
        }
    }

    fn start(&mut self, channel: u32) -> PduResult<Vec<DvcMessage>> {
        self.channel = channel;
        self.unzip = zgfx::Decompressor::new();
        self.real.start(channel)
    }

    fn close(&mut self, channel: u32) {
        self.forget();
        self.batch.clear();
        self.surfaces.clear();
        self.acks.clear();
        self.frame = None;
        self.real.close(channel);
        self.screen.pipeline(None);
    }

    // ---- What the browser and its line can do ----

    /// A browser came or went. One that came says again what it decodes.
    pub fn set_visible(&mut self, visible: bool) {
        if let Some(stream) = &mut self.stream {
            stream.sending = false;
            self.asked = visible.then(Instant::now);
        }
        if visible {
            self.decodes = false;
        }
        self.visible = visible;
        self.screen.set_visible(visible);
        self.answer();
    }

    pub fn set_decodes(&mut self, decodes: bool) {
        self.decodes = decodes;
        self.again = None;
        let again = self.asked.take().is_some();
        if !decodes || (again && !self.repeat()) {
            self.stop();
        }
    }

    /// Sends what was kept to a browser that came back. It decodes that sooner
    /// than it would be decoded and encoded here.
    fn repeat(&mut self) -> bool {
        let Some(stream) = &mut self.stream else { return true };
        if !self.allowed || !stream.whole || stream.reset.is_some() {
            return false;
        }
        stream.sending = true;
        let cover = self.screen.covered();
        for (i, picture) in stream.kept.iter().enumerate() {
            // Only the last one is looked at.
            let areas = if i + 1 == stream.kept.len() { &cover[..] } else { &[] };
            send(&self.screen, &self.out, true, picture, areas);
        }
        true
    }

    pub fn set_allowed(&mut self, allowed: bool) {
        self.allowed = allowed;
        if !allowed && self.visible {
            self.stop();
        }
    }

    /// Whether the browser gets the H.264 of the machine.
    pub fn passing(&self) -> bool {
        self.stream.as_ref().is_some_and(|s| s.sending)
    }

    /// Called when the browser answered, and each second.
    pub fn answered(&mut self) {
        if self.asked.is_some_and(|at| at.elapsed() > TO_SAY) {
            self.stop();
        }
        let (behind, waits) = self.screen.behind();
        if waits > TOO_LATE && self.stream.as_ref().is_some_and(|s| s.sending) {
            tracing::info!("the line is too slow for the H.264 of the machine");
            self.again = Some(Instant::now() + self.pause);
            self.pause = (self.pause * 2).min(LONGEST_BREAK);
            self.stop();
        } else if !behind {
            self.answer();
        }
    }

    /// Tells the machine about the frames it may forget, so that it goes on.
    fn answer(&mut self) {
        let Some(input) = self.input.get() else { return };
        while !self.acks.is_empty() {
            let Ok(room) = input.try_reserve() else { return }; // the next call tries again
            let messages = self.acks.drain(..).collect();
            match ironrdp_dvc::encode_dvc_messages(self.channel, messages, ironrdp_svc::ChannelFlags::empty()) {
                Ok(messages) => room.send(RdpInputEvent::SendDvcMessages { channel_id: self.channel, messages }),
                Err(error) => tracing::warn!(%error, "an answer to the machine was lost"),
            }
        }
        self.screen.held.store(false, Ordering::Release);
    }

    // ---- What the machine sends ----

    pub fn process(&mut self, payload: &[u8]) -> PduResult<Vec<DvcMessage>> {
        let mut data = Vec::new();
        self.unzip.decompress(payload, &mut data).map_err(|e| pdu_other_err!("graphics data", source: e))?;
        let mut rest = data.as_slice();
        while !rest.is_empty() {
            let size = rest.get(4..8).map_or(0, |b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize);
            if size < 8 || size > rest.len() {
                return Err(pdu_other_err!("a graphics command has a wrong length"));
            }
            let (one, more) = rest.split_at(size);
            self.command(u16::from_le_bytes([one[0], one[1]]), one)?;
            rest = more;
        }
        self.flush()?;
        self.drain(false);
        Ok(std::mem::take(&mut self.answers))
    }

    fn command(&mut self, kind: u16, raw: &[u8]) -> PduResult<()> {
        let word = |at: usize| raw.get(at..at + 2).map_or(0, |b| u16::from_le_bytes([b[0], b[1]]));
        let parse = || decode::<GfxPdu>(raw).map_err(|e| pdu_other_err!("graphics command", source: e));
        let surface = word(8);
        let ours = self.stream.as_ref().is_some_and(|s| s.surface == surface);
        match kind {
            cmd::WIRE_1 if word(10) == Codec1Type::Avc420 as u16 => {
                if let GfxPdu::WireToSurface1(wire) = parse()? {
                    return self.picture(wire, raw);
                }
            }
            cmd::WIRE_1 if [Codec1Type::Avc444 as u16, Codec1Type::Avc444v2 as u16].contains(&word(10)) => {
                // Two pictures in one, which no browser puts together.
                self.strikes = MAX_STRIKES;
                self.stop();
                self.painted = true;
            }
            cmd::WIRE_1 | cmd::WIRE_2 | cmd::SOLID_FILL | cmd::CACHE_TO_SURFACE => self.painted = true,
            cmd::SURFACE_TO_SURFACE | cmd::SURFACE_TO_CACHE => {
                if ours {
                    self.decode_kept(true);
                }
                self.painted |= kind == cmd::SURFACE_TO_SURFACE;
            }
            cmd::START_FRAME => {
                if let GfxPdu::StartFrame(start) = parse()? {
                    self.frame = Some((raw.to_vec(), start.frame_id));
                }
            }
            cmd::END_FRAME => {
                self.batch.extend_from_slice(raw);
                self.end_frame()?;
                return Ok(());
            }
            cmd::CREATE_SURFACE => {
                if ours {
                    self.forget();
                }
                if let GfxPdu::CreateSurface(s) = parse()? {
                    self.surfaces.insert(s.surface_id, Surface { width: s.width, height: s.height, plain: false });
                }
            }
            cmd::DELETE_SURFACE => {
                if ours {
                    self.forget();
                }
                self.surfaces.remove(&surface);
            }
            cmd::MAP_TO_OUTPUT => {
                if let GfxPdu::MapSurfaceToOutput(map) = parse()? {
                    let plain = (map.output_origin_x, map.output_origin_y) == (0, 0);
                    if ours && plain {
                        self.decode_kept(true);
                    } else if ours {
                        self.stop();
                    }
                    // The next frame shows all of the surface again.
                    self.painted = true;
                    if let Some(s) = self.surfaces.get_mut(&surface) {
                        s.plain = plain;
                    }
                }
            }
            cmd::MAP_TO_WINDOW | cmd::MAP_TO_SCALED_OUTPUT | cmd::MAP_TO_SCALED_WINDOW => {
                if ours {
                    self.stop();
                }
                self.painted = true;
                if let Some(s) = self.surfaces.get_mut(&surface) {
                    s.plain = false;
                }
            }
            cmd::RESET_GRAPHICS => {
                // Most often the surface goes with it, and nothing has to be decoded.
                let shown = self.screen.covered();
                if let Some(stream) = &mut self.stream {
                    stream.sending = false;
                    stream.reset.get_or_insert(shown);
                }
                self.screen.uncover(false);
                self.sizes.extend_from_slice(raw);
            }
            cmd::CAPS_CONFIRM => self.sizes.extend_from_slice(raw),
            _ => {}
        }
        self.batch.extend_from_slice(raw);
        Ok(())
    }

    fn end_frame(&mut self) -> PduResult<()> {
        let before = self.answers.len();
        self.flush()?;
        let ack = if self.answers.len() > before { self.answers.pop() } else { None };
        self.drain(false);
        self.frame = None;
        self.painted = false;
        if let Some(s) = &self.stream {
            let most = if s.whole { MAX_PICTURES } else { MAX_LOOSE };
            if s.bytes > MAX_KEPT || s.kept.len() > most {
                self.decode(AT_ONCE, true);
            }
        }
        self.acks.extend(ack);
        // Set before looking, so that an answer that comes now is not missed.
        self.screen.held.store(true, Ordering::Release);
        if self.stream.as_ref().is_some_and(|s| s.sending) {
            self.answered();
        }
        if !self.stream.as_ref().is_some_and(|s| s.sending) || !self.screen.behind().0 {
            // In the order they belong in: none is waiting in the queue of the session.
            self.answers.extend(self.acks.drain(..));
            self.screen.held.store(false, Ordering::Release);
        }
        Ok(())
    }

    /// An H.264 picture: passed on, or left to IronRDP.
    fn picture(&mut self, wire: WireToSurface1Pdu, raw: &[u8]) -> PduResult<()> {
        let id = wire.surface_id;
        let avc = decode::<Avc420BitmapStream<'_>>(&wire.bitmap_data)
            .map_err(|e| pdu_other_err!("H.264 picture", source: e))?;
        let converted = is_avc_format(avc.data).then(|| avc_to_annex_b(avc.data));
        let unit = AccessUnit::parse(converted.as_deref().unwrap_or(avc.data));
        if self.sets.0 != id {
            self.sets = (id, ParameterSets::default());
        }
        self.sets.1.update(&unit);
        let key = self.sets.1.key_access_unit(&unit);

        match &mut self.stream {
            Some(s) if s.surface != id => {
                self.strikes += 1;
                self.stop();
            }
            Some(s) if s.reset.is_some() => {
                // The same surface goes on after all.
                if key.is_some() {
                    self.stream = None;
                } else {
                    self.stop();
                }
            }
            _ => {}
        }
        let areas = self.areas(&wire, &avc.rectangles);
        let fits = |sps: &ironrdp_egfx::annex_b::SequenceParameterSet| {
            areas.as_ref().is_some_and(|a| a.iter().all(|a| a.2 <= sps.width as usize && a.3 <= sps.height as usize))
        };
        if self.stream.is_none() {
            let rested = self.again.is_none_or(|at| at <= Instant::now());
            let wanted = !self.visible || (self.decodes && self.allowed && rested);
            if self.strikes < MAX_STRIKES && wanted && key.as_ref().is_some_and(|k| fits(&k.sps)) {
                let (surface, format) = (id, wire.pixel_format);
                let sending = self.visible;
                self.stream =
                    Some(Stream { surface, format, kept: Vec::new(), bytes: 0, sending, whole: false, reset: None });
            }
        } else if areas.is_none() || key.as_ref().is_some_and(|k| !fits(&k.sps)) {
            self.strikes += 1;
            self.stop();
        }
        if self.stream.is_none() {
            self.painted = true;
            self.batch.extend_from_slice(raw);
            return Ok(());
        }
        if self.painted {
            // What was painted before the picture goes below it.
            self.commit()?;
        }
        let (Some(stream), Some(areas)) = (&mut self.stream, areas) else { return Ok(()) };
        let codec = key.as_ref().map(|k| k.sps.codec_string());
        let data = match key {
            Some(key) => {
                stream.kept.clear();
                stream.bytes = 0;
                stream.whole = true;
                key.data
            }
            None => unit.data.to_vec(),
        };
        let picture = Picture { data, codec, bounds: wire.destination_rectangle };
        send(&self.screen, &self.out, stream.sending, &picture, &areas);
        stream.bytes += picture.data.len();
        stream.kept.push(picture);
        Ok(())
    }

    /// Where the parts of a picture go, if that is where they are in it.
    fn areas(&self, wire: &WireToSurface1Pdu, parts: &[ExclusiveRectangle]) -> Option<Vec<Area>> {
        let surface = self.surfaces.get(&wire.surface_id).filter(|s| s.plain)?;
        let bounds = &wire.destination_rectangle;
        let parts = match parts {
            [] if (bounds.left, bounds.top) == (0, 0) => std::slice::from_ref(bounds),
            [] => return None,
            parts => parts,
        };
        let areas = parts.iter().map(|r| {
            let (right, bottom) = (r.right.min(surface.width), r.bottom.min(surface.height));
            (usize::from(r.left), usize::from(r.top), usize::from(right), usize::from(bottom))
        });
        let areas: Vec<Area> = areas.filter(|a| a.0 < a.2 && a.1 < a.3).collect();
        (areas.len() <= usize::from(u16::MAX)).then_some(areas)
    }

    /// Ends passing on. The browser gets the desktop from the screen again.
    fn stop(&mut self) {
        let Some(stream) = &self.stream else { return };
        let fresh = stream.reset.is_none();
        self.asked = None;
        self.decode_kept(fresh);
        self.stream = None;
        self.screen.uncover(fresh);
        self.answer();
    }

    /// Ends passing on when nothing that was passed on is needed any more.
    fn forget(&mut self) {
        if self.stream.take().is_some() {
            self.screen.uncover(false);
            self.answer();
        }
    }

    /// Has IronRDP decode what was kept back, so that it and the screen have the
    /// pixels. `shown` says that the browser has them already.
    fn decode_kept(&mut self, shown: bool) {
        self.decode(usize::MAX, shown);
    }

    /// The same for the oldest pictures. Pixels come only with the last of all.
    fn decode(&mut self, count: usize, shown: bool) {
        if self.stream.as_ref().is_none_or(|s| s.kept.is_empty()) {
            return;
        }
        // What was painted since the last picture stays on top of it.
        if let Err(error) = self.pause_frame() {
            tracing::warn!(%error, "a graphics command could not be carried out");
        }
        let Some(stream) = &mut self.stream else { return };
        let last = stream.kept.len() - 1;
        let some: Vec<Picture> = stream.kept.drain(..count.min(last + 1)).collect();
        stream.whole = false;
        stream.bytes -= some.iter().map(|p| p.data.len()).sum::<usize>();
        let (surface, format) = (stream.surface, stream.format);
        let cover = stream.reset.clone().unwrap_or_else(|| self.screen.covered());
        // Every picture has to be decoded and only the last one is looked at. An
        // earlier one paints a pixel that the last one paints again.
        let probe = cover.first().map_or((0, 0, 0, 0), |a| (a.0, a.1, a.0 + 1, a.1 + 1));
        let region = |a: &Area| Avc420Region::new(a.0 as u16, a.1 as u16, a.2 as u16, a.3 as u16, 0, 100);
        let mut frame = own_start();
        for (i, picture) in some.into_iter().enumerate() {
            let areas = if i == last && !cover.is_empty() { &cover[..] } else { std::slice::from_ref(&probe) };
            let regions: Vec<Avc420Region> = areas.iter().map(region).collect();
            frame.extend(bytes(&GfxPdu::WireToSurface1(WireToSurface1Pdu {
                surface_id: surface,
                codec_id: Codec1Type::Avc420,
                pixel_format: format,
                destination_rectangle: picture.bounds,
                bitmap_data: encode_avc420_bitmap_stream(&regions, &picture.data),
            })));
        }
        frame.extend(bytes(&GfxPdu::EndFrame(EndFramePdu { frame_id: OWN_FRAME })));
        let result = self.real.process(self.channel, &zgfx::wrap_uncompressed(&frame)).and_then(|_| {
            self.drain(shown);
            self.resume_frame()
        });
        if let Err(error) = result {
            tracing::warn!(%error, "H.264 that was kept back could not be decoded");
        }
    }

    /// Puts what was painted so far on the screen, in the middle of a frame.
    fn commit(&mut self) -> PduResult<()> {
        self.pause_frame()?;
        self.resume_frame()
    }

    fn pause_frame(&mut self) -> PduResult<()> {
        self.flush()?;
        let (mut frame, id) = match self.frame {
            Some((_, id)) => (Vec::new(), id),
            None if self.painted => (own_start(), OWN_FRAME),
            None => return Ok(()),
        };
        frame.extend(bytes(&GfxPdu::EndFrame(EndFramePdu { frame_id: id })));
        self.real.process(self.channel, &zgfx::wrap_uncompressed(&frame))?;
        self.drain(false);
        self.painted = false;
        Ok(())
    }

    fn resume_frame(&mut self) -> PduResult<()> {
        if let Some((start, _)) = &self.frame {
            self.real.process(self.channel, &zgfx::wrap_uncompressed(start))?;
        }
        Ok(())
    }

    fn flush(&mut self) -> PduResult<()> {
        if !self.batch.is_empty() {
            self.answers.extend(self.real.process(self.channel, &zgfx::wrap_uncompressed(&self.batch))?);
            self.batch.clear();
        }
        Ok(())
    }

    fn drain(&mut self, shown: bool) {
        if let Some((width, height)) = self.real.take_output_reset() {
            self.screen.pipeline(Some((width.into(), height.into())));
        }
        for view in self.real.drain_output_views() {
            let r = &view.region;
            let area = (r.left.into(), r.top.into(), r.right.into(), r.bottom.into());
            self.screen.paint(area, view.stride, &view.data, shown);
        }
    }
}

fn send(screen: &Screen, out: &Out, send: bool, picture: &Picture, areas: &[Area]) {
    let codec = picture.codec.as_deref();
    let changed = (send && codec.is_some()).then(|| tell_browsers(&picture.data));
    screen.video(out, send, codec, areas, changed.as_deref().unwrap_or(&picture.data));
}

fn own_start() -> Vec<u8> {
    let timestamp = Timestamp { milliseconds: 0, seconds: 0, minutes: 0, hours: 0 };
    bytes(&GfxPdu::StartFrame(StartFramePdu { timestamp, frame_id: OWN_FRAME }))
}

fn bytes(pdu: &GfxPdu) -> Vec<u8> {
    encode_vec(pdu).expect("a command of ours fits into memory")
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use ironrdp_egfx::decode::{H264Decoder, Yuv420Frame};
    use ironrdp_egfx::pdu::{
        CacheToSurfacePdu, CapabilitiesConfirmPdu, CapabilitiesV81Flags, CapabilitySet, Color, CreateSurfacePdu,
        DeleteSurfacePdu, MapSurfaceToOutputPdu, Point, ResetGraphicsPdu, SolidFillPdu, SurfaceToCachePdu,
        SurfaceToSurfacePdu,
    };

    use super::*;
    use crate::proto::{FRAME, VIDEO};
    use crate::screen::Quality;
    use crate::screen::tests::{EXACT, draw};

    const W: usize = 400;
    const H: usize = 272;

    struct Random(u64);
    impl Random {
        fn below(&mut self, n: usize) -> usize {
            self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (self.0 >> 33) as usize % n
        }
        fn rectangle(&mut self) -> ExclusiveRectangle {
            let (left, top) = (self.below(W - 8), self.below(H - 8));
            let (right, bottom) = (left + 1 + self.below(W - left), top + 1 + self.below(H - top));
            ExclusiveRectangle {
                left: left as u16,
                top: top as u16,
                right: right.min(W) as u16,
                bottom: bottom.min(H) as u16,
            }
        }
    }

    fn decoder() -> Box<dyn H264Decoder> {
        H264DecoderFactory::platform_default().unwrap().create().unwrap()
    }

    /// A machine that encodes its desktop, and names exactly what changed.
    struct Machine {
        encoder: openh264::encoder::Encoder,
        decoder: Box<dyn H264Decoder>,
        rgb: Vec<u8>,
        last: Vec<u8>,
    }

    impl Machine {
        fn new() -> Self {
            let encoder = openh264::encoder::Encoder::new().unwrap();
            Self { encoder, decoder: decoder(), rgb: vec![90; W * H * 3], last: Vec::new() }
        }

        fn picture(&mut self, random: &mut Random, key: bool) -> GfxPdu {
            let r = random.rectangle();
            let colour = [random.below(256) as u8, random.below(256) as u8, random.below(256) as u8];
            for y in usize::from(r.top)..usize::from(r.bottom) {
                for x in usize::from(r.left)..usize::from(r.right) {
                    let p = (y * W + x) * 3;
                    self.rgb[p..p + 3].copy_from_slice(&colour);
                }
            }
            if key {
                self.encoder.force_intra_frame();
            }
            let source = openh264::formats::RgbSliceU8::new(&self.rgb, (W, H));
            let yuv = openh264::formats::YUVBuffer::from_rgb_source(source);
            let stream = self.encoder.encode(&yuv).unwrap().to_vec();
            let now = self.decoder.decode_yuv420(&stream).unwrap().to_rgba();
            let line = now.width() as usize * 4;
            let mut regions = Vec::new();
            for y in (0..H).step_by(16) {
                for x in (0..W).step_by(16) {
                    let same = (y..y + 16).all(|y| {
                        let at = y * line + x * 4;
                        self.last.get(at..at + 64) == Some(&now.data()[at..at + 64])
                    });
                    if !same {
                        regions.push(Avc420Region::new(x as u16, y as u16, x as u16 + 16, y as u16 + 16, 22, 100));
                    }
                }
            }
            self.last = now.data().to_vec();
            if regions.is_empty() {
                regions.push(Avc420Region::new(0, 0, 16, 16, 22, 100));
            }
            GfxPdu::WireToSurface1(WireToSurface1Pdu {
                surface_id: 1,
                codec_id: Codec1Type::Avc420,
                pixel_format: PixelFormat::XRgb,
                destination_rectangle: ExclusiveRectangle { left: 0, top: 0, right: W as u16, bottom: H as u16 },
                bitmap_data: encode_avc420_bitmap_stream(&regions, &stream),
            })
        }
    }

    fn desktop() -> Vec<GfxPdu> {
        vec![
            GfxPdu::ResetGraphics(ResetGraphicsPdu { width: W as u32, height: H as u32, monitors: Vec::new() }),
            GfxPdu::DeleteSurface(DeleteSurfacePdu { surface_id: 1 }),
            GfxPdu::CreateSurface(CreateSurfacePdu {
                surface_id: 1,
                width: W as u16,
                height: H as u16,
                pixel_format: PixelFormat::XRgb,
            }),
            GfxPdu::MapSurfaceToOutput(MapSurfaceToOutputPdu { surface_id: 1, output_origin_x: 0, output_origin_y: 0 }),
        ]
    }

    /// Draws what arrives and answers, as the page does.
    struct Browser {
        canvas: Vec<u32>,
        decoder: Option<Box<dyn H264Decoder>>,
        videos: usize,
    }

    impl Browser {
        fn take(&mut self, kind: u8, body: &[u8]) -> u32 {
            match kind {
                FRAME => {
                    draw(&mut self.canvas, body);
                }
                VIDEO => self.video(body),
                _ => {}
            }
            u32::from_le_bytes(body[..4].try_into().unwrap())
        }

        fn video(&mut self, body: &[u8]) {
            let word = |at: usize| usize::from(u16::from_le_bytes([body[at], body[at + 1]]));
            let (key, name, count) = (body[8] != 0, usize::from(body[9]), word(10));
            let data = &body[12 + count * 8 + name..];
            self.videos += 1;
            self.canvas.resize(W * H, 0);
            if key {
                assert!(body[12 + count * 8..].starts_with(b"avc1."));
                self.decoder = Some(decoder());
            }
            let mut picture = Yuv420Frame::default();
            let decoder = self.decoder.as_mut().expect("the first picture is a key picture");
            decoder.decode_yuv420_into(data, &mut picture).unwrap();
            let rgba = picture.to_rgba();
            for i in 0..count {
                let at = 12 + i * 8;
                let (x, y, w, h) = (word(at), word(at + 2), word(at + 4), word(at + 6));
                for row in y..y + h {
                    for column in x..x + w {
                        let p = &rgba.data()[(row * rgba.width() as usize + column) * 4..];
                        self.canvas[row * W + column] = u32::from_be_bytes([0, p[0], p[1], p[2]]);
                    }
                }
            }
        }
    }

    struct Pipe(mpsc::Sender<u8>);
    impl std::io::Write for Pipe {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            data.iter().for_each(|b| _ = self.0.send(*b));
            Ok(data.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    struct Rig {
        graphics: Arc<Mutex<Graphics>>,
        screen: Arc<Screen>,
        browser: Arc<Mutex<Browser>>,
        input: tokio::sync::mpsc::Receiver<RdpInputEvent>,
        plain: GraphicsPipelineClient,
        expected: Vec<u32>,
        answers: usize,
        frames: usize,
    }

    impl Rig {
        fn new(quality: Quality, answers: bool) -> Self {
            let (sender, receiver) = mpsc::channel();
            let out = Out::start(Pipe(sender));
            let screen = Screen::new(quality);
            let (input, events) = RdpInputSender::channel(128);
            let cell = Arc::new(OnceLock::new());
            let _ = cell.set(input);
            let mut graphics = Graphics::new(Arc::clone(&screen), out.clone(), cell, true);
            graphics.start(7).unwrap();
            let graphics = Arc::new(Mutex::new(graphics));
            std::thread::spawn({
                let screen = Arc::clone(&screen);
                move || screen.encode(&out)
            });
            let browser = Arc::new(Mutex::new(Browser { canvas: Vec::new(), decoder: None, videos: 0 }));
            std::thread::spawn({
                let (browser, screen, graphics) = (Arc::clone(&browser), Arc::clone(&screen), Arc::clone(&graphics));
                move || {
                    let mut pipe = std::io::BufReader::new(Reader(receiver));
                    while let Ok(Some((kind, body))) = crate::proto::read(&mut pipe) {
                        let id = browser.lock().unwrap().take(kind, &body);
                        if answers {
                            screen.acknowledge(id);
                            if screen.held.load(Ordering::Acquire) {
                                graphics.lock().unwrap().answered();
                            }
                        }
                    }
                }
            });
            let mut plain = client();
            plain.start(7).unwrap();
            let (expected, input) = (Vec::new(), events);
            let mut rig = Self { graphics, screen, browser, input, plain, expected, answers: 0, frames: 0 };
            let caps = CapabilitySet::V8_1 { flags: CapabilitiesV81Flags::AVC420_ENABLED };
            rig.send(&[GfxPdu::CapabilitiesConfirm(CapabilitiesConfirmPdu::from_typed(&caps))]);
            rig.send(&desktop());
            rig
        }

        fn send(&mut self, pdus: &[GfxPdu]) {
            let payload = zgfx::wrap_uncompressed(&pdus.iter().flat_map(bytes).collect::<Vec<u8>>());
            self.plain.process(7, &payload).unwrap();
            if self.plain.take_output_reset().is_some() {
                self.expected = vec![0; W * H];
            }
            for view in self.plain.drain_output_views() {
                let r = &view.region;
                for (y, line) in (usize::from(r.top)..usize::from(r.bottom)).zip(view.data.chunks(view.stride)) {
                    for (x, p) in (usize::from(r.left)..usize::from(r.right)).zip(line.as_chunks::<4>().0) {
                        self.expected[y * W + x] = u32::from_be_bytes([0, p[0], p[1], p[2]]);
                    }
                }
            }
            self.answers += self.graphics.lock().unwrap().process(&payload).unwrap().len();
        }

        fn frame(&mut self, mut pdus: Vec<GfxPdu>) {
            self.frames += 1;
            let frame_id = self.frames as u32;
            let timestamp = Timestamp { milliseconds: 0, seconds: 0, minutes: 0, hours: 0 };
            pdus.insert(0, GfxPdu::StartFrame(StartFramePdu { timestamp, frame_id }));
            pdus.push(GfxPdu::EndFrame(EndFramePdu { frame_id }));
            self.send(&pdus);
        }

        fn late_answers(&mut self) {
            while let Ok(RdpInputEvent::SendDvcMessages { channel_id: 7, messages }) = self.input.try_recv() {
                self.answers += messages.len();
            }
        }

        fn same(&mut self, what: &str) {
            let until = Instant::now() + Duration::from_secs(5);
            loop {
                std::thread::sleep(Duration::from_millis(20));
                let browser = self.browser.lock().unwrap();
                let wrong = self.expected.iter().zip(&browser.canvas).position(|(a, b)| a != b);
                if wrong.is_none() && browser.canvas.len() == self.expected.len() {
                    return;
                }
                let found = wrong.map(|i| (i % W, i / W, self.expected[i], browser.canvas[i]));
                assert!(Instant::now() < until, "{what}: x, y, expected, got: {found:x?}");
            }
        }
    }

    struct Reader(mpsc::Receiver<u8>);
    impl std::io::Read for Reader {
        fn read(&mut self, to: &mut [u8]) -> std::io::Result<usize> {
            let Ok(first) = self.0.recv() else { return Ok(0) };
            to[0] = first;
            let mut n = 1;
            while n < to.len() {
                let Ok(byte) = self.0.try_recv() else { break };
                to[n] = byte;
                n += 1;
            }
            Ok(n)
        }
    }

    fn other(random: &mut Random) -> GfxPdu {
        let r = random.rectangle();
        let point = Point { x: random.below(W / 2) as u16, y: random.below(H / 2) as u16 };
        let small = ExclusiveRectangle { right: r.right.min(r.left + 90), bottom: r.bottom.min(r.top + 70), ..r };
        match random.below(5) {
            0 | 1 => GfxPdu::SolidFill(SolidFillPdu {
                surface_id: 1,
                fill_pixel: Color { b: random.below(256) as u8, g: random.below(256) as u8, r: 9, xa: 255 },
                rectangles: vec![small],
            }),
            2 => GfxPdu::SurfaceToSurface(SurfaceToSurfacePdu {
                source_surface_id: 1,
                destination_surface_id: 1,
                source_rectangle: small,
                destination_points: vec![point],
            }),
            3 => GfxPdu::SurfaceToCache(SurfaceToCachePdu {
                surface_id: 1,
                cache_key: 5,
                cache_slot: 3,
                source_rectangle: small,
            }),
            _ => GfxPdu::CacheToSurface(CacheToSurfacePdu {
                cache_slot: 3,
                surface_id: 1,
                destination_points: vec![point],
            }),
        }
    }

    #[test]
    fn the_browser_shows_what_plain_decoding_shows() {
        // Threads of their own: the encoder needs those of rayon.
        std::thread::scope(|scope| {
            for seed in 1..=12 {
                scope.spawn(move || random_session(seed));
            }
        });
    }

    fn random_session(seed: u64) {
        let mut random = Random(seed * 7919);
        let mut machine = Machine::new();
        let mut rig = Rig::new(EXACT, true);
        rig.graphics.lock().unwrap().set_decodes(true);
        let mut key = true;
        for step in 0..150 {
            match random.below(40) {
                0 => {
                    // Another browser, or the same one after a reload.
                    rig.graphics.lock().unwrap().set_visible(false);
                    rig.frame(vec![machine.picture(&mut random, false)]);
                    rig.graphics.lock().unwrap().set_visible(true);
                    rig.graphics.lock().unwrap().set_decodes(random.below(4) > 0);
                }
                1 => {
                    rig.send(&desktop());
                    machine = Machine::new();
                    key = true;
                }
                2 => rig.graphics.lock().unwrap().set_decodes(random.below(2) > 0),
                _ => {}
            }
            let mut pdus = Vec::new();
            for _ in 0..1 + random.below(3) {
                if key || random.below(3) > 0 {
                    let now = key || random.below(20) == 0;
                    pdus.push(machine.picture(&mut random, now));
                    key = false;
                } else {
                    pdus.push(other(&mut random));
                }
            }
            rig.frame(pdus);
            if step % 10 == 9 {
                rig.same(&format!("seed {seed}, step {step}"));
            }
        }
        rig.graphics.lock().unwrap().answered();
        rig.late_answers();
        assert_eq!(rig.answers, rig.frames, "every frame is answered once");
        assert!(rig.browser.lock().unwrap().videos > 20, "most pictures were passed on");
    }

    #[test]
    fn a_line_that_is_too_slow_gets_no_video() {
        let mut random = Random(3);
        let mut machine = Machine::new();
        let mut rig = Rig::new(EXACT, false);
        rig.graphics.lock().unwrap().set_decodes(true);
        for i in 0..8 {
            rig.frame(vec![machine.picture(&mut random, i == 0)]);
        }
        rig.late_answers();
        assert!(rig.answers < rig.frames, "the machine waits for the browser");
        std::thread::sleep(TOO_LATE + Duration::from_millis(50));
        rig.graphics.lock().unwrap().answered();
        rig.late_answers();
        assert_eq!(rig.answers, rig.frames);
        assert!(rig.graphics.lock().unwrap().stream.is_none());
        rig.screen.acknowledge(8);
        rig.same("the screen took over");
        rig.frame(vec![machine.picture(&mut random, true)]);
        assert!(rig.graphics.lock().unwrap().stream.is_none(), "not tried again at once");
    }

    #[test]
    fn a_machine_without_key_pictures_is_decoded_little_by_little() {
        let mut random = Random(9);
        let mut machine = Machine::new();
        let mut rig = Rig::new(EXACT, true);
        rig.graphics.lock().unwrap().set_decodes(true);
        let kept = |rig: &Rig| rig.graphics.lock().unwrap().stream.as_ref().unwrap().kept.len();
        for i in 0..MAX_PICTURES {
            rig.frame(vec![machine.picture(&mut random, i == 0)]);
        }
        assert_eq!(kept(&rig), MAX_PICTURES);
        for _ in 0..150 {
            rig.frame(vec![machine.picture(&mut random, false)]);
        }
        assert!(kept(&rig) <= MAX_LOOSE);
        rig.same("as video");
        rig.graphics.lock().unwrap().set_decodes(false);
        rig.same("decoded here");
    }

    #[test]
    fn a_browser_that_comes_back_gets_what_it_missed() {
        let mut random = Random(5);
        let mut machine = Machine::new();
        let mut rig = Rig::new(EXACT, true);
        rig.graphics.lock().unwrap().set_decodes(true);
        rig.frame(vec![machine.picture(&mut random, true)]);
        rig.same("the first picture");
        rig.graphics.lock().unwrap().set_visible(false);
        for _ in 0..5 {
            rig.frame(vec![machine.picture(&mut random, false)]);
        }
        let before = rig.browser.lock().unwrap().videos;
        rig.graphics.lock().unwrap().set_visible(true);
        rig.graphics.lock().unwrap().set_decodes(true);
        rig.same("sent again");
        assert_eq!(rig.browser.lock().unwrap().videos, before + 6);
        assert!(rig.graphics.lock().unwrap().stream.is_some(), "and it goes on as it was");

        // One that says nothing gets the desktop the other way.
        rig.graphics.lock().unwrap().set_visible(true);
        std::thread::sleep(TO_SAY + Duration::from_millis(50));
        rig.graphics.lock().unwrap().answered();
        assert!(rig.graphics.lock().unwrap().stream.is_none());
        rig.same("without an answer");
    }

    #[test]
    fn the_session_finds_its_own_pipeline() {
        let (out, input) = (Out::start(std::io::sink()), Arc::new(OnceLock::new()));
        let graphics = Graphics::new(Screen::new(EXACT), out, input, true);
        let pipeline = Pipeline::new(Arc::new(Mutex::new(graphics)));
        assert!(pipeline.as_any().is::<GraphicsPipelineClient>());
    }

    /// What a desktop takes: VIEWPORT_CASE is "h264" or "progressive", and
    /// VIEWPORT_SIZE its size. VIEWPORT_KEEP leaves the allocator as it is.
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    #[test]
    #[ignore = "a measurement, run alone with --release --ignored --nocapture"]
    fn measure_memory() {
        let ours = std::env::var_os("VIEWPORT_KEEP").is_none();
        if ours {
            crate::memory::at_start();
        }
        let size = std::env::var("VIEWPORT_SIZE").unwrap_or("1920x1080".into());
        let (w, h) = size.split_once('x').map(|(w, h)| (w.parse().unwrap(), h.parse().unwrap())).unwrap();
        let h264 = std::env::var("VIEWPORT_CASE").is_ok_and(|c| c == "h264");
        let sizes = [(w, h), ((w * 3 / 4) & !15, (h * 3 / 4) & !15)];
        let pictures = sizes.map(|(w, h)| if h264 { noisy_h264(w, h) } else { vec![noisy_tiles(w, h)] });

        let screen = Screen::new(Quality { fps: 0, ..Quality::default() });
        let out = Out::start(std::io::sink());
        let mut graphics = Graphics::new(Arc::clone(&screen), out.clone(), Arc::new(OnceLock::new()), true);
        graphics.start(7).unwrap();
        std::thread::spawn({
            let screen = Arc::clone(&screen);
            move || screen.encode(&out)
        });
        let mut keeper = crate::memory::Keeper::default();
        let tell = |what: &str| {
            let rollup = std::fs::read_to_string("/proc/self/smaps_rollup").unwrap();
            let anonymous = rollup.lines().find(|l| l.starts_with("Anonymous:")).unwrap();
            let anonymous: usize = anonymous.split_whitespace().nth(1).unwrap().parse().unwrap();
            // SAFETY: only reads the counters of the allocator.
            let m = unsafe { libc::mallinfo2() };
            let (used, free) = ((m.uordblks + m.hblkhd) >> 20, m.fordblks >> 20);
            println!("{size} {what}: {} MiB resident, {used} in use, {free} free", anonymous / 1024);
        };
        println!("{size} frames of {} KiB", pictures[0].iter().map(Vec::len).max().unwrap() / 1024);
        tell("before");
        let (mut frame_id, mut now) = (0, Instant::now());
        let (mut decoding, mut giving, mut timed) = (Duration::ZERO, Duration::ZERO, 0);
        for round in 0..11 {
            for (i, (w, h)) in sizes.into_iter().enumerate() {
                let id = (round * 2 + i) as u16 + 1;
                let mut pdus = vec![GfxPdu::ResetGraphics(ResetGraphicsPdu {
                    width: w as u32,
                    height: h as u32,
                    monitors: Vec::new(),
                })];
                if id > 1 {
                    pdus.push(GfxPdu::DeleteSurface(DeleteSurfacePdu { surface_id: id - 1 }));
                }
                let pixel_format = PixelFormat::XRgb;
                let (width, height) = (w as u16, h as u16);
                pdus.push(GfxPdu::CreateSurface(CreateSurfacePdu { surface_id: id, width, height, pixel_format }));
                pdus.push(GfxPdu::MapSurfaceToOutput(MapSurfaceToOutputPdu {
                    surface_id: id,
                    output_origin_x: 0,
                    output_origin_y: 0,
                }));
                for n in 0..if round == 0 { 80 } else { 8 } {
                    frame_id += 1;
                    let timestamp = Timestamp { milliseconds: 0, seconds: 0, minutes: 0, hours: 0 };
                    pdus.push(GfxPdu::StartFrame(StartFramePdu { timestamp, frame_id }));
                    let data = pictures[i][n % pictures[i].len()].clone();
                    pdus.push(if h264 {
                        GfxPdu::WireToSurface1(WireToSurface1Pdu {
                            surface_id: id,
                            codec_id: Codec1Type::Avc420,
                            pixel_format,
                            destination_rectangle: ExclusiveRectangle { left: 0, top: 0, right: width, bottom: height },
                            bitmap_data: encode_avc420_bitmap_stream(
                                &[Avc420Region::new(0, 0, width, height, 22, 100)],
                                &data,
                            ),
                        })
                    } else {
                        GfxPdu::WireToSurface2(ironrdp_egfx::pdu::WireToSurface2Pdu {
                            surface_id: id,
                            codec_id: ironrdp_egfx::pdu::Codec2Type::RemoteFxProgressive,
                            codec_context_id: 1,
                            pixel_format,
                            bitmap_data: data,
                        })
                    });
                    pdus.push(GfxPdu::EndFrame(EndFramePdu { frame_id }));
                    let data = zgfx::wrap_uncompressed(&pdus.iter().flat_map(bytes).collect::<Vec<u8>>());
                    let at = Instant::now();
                    graphics.process(&data).unwrap();
                    decoding += at.elapsed();
                    timed += 1;
                    pdus.clear();
                    std::thread::sleep(Duration::from_millis(60));
                    (0..40).for_each(|back| screen.acknowledge((screen.counters().frames as u32).saturating_sub(back)));
                }
                if (round, i) == (0, 0) {
                    let c = screen.counters();
                    println!(
                        "{size} {:.1} ms to decode a frame, {:.1} ms to encode one",
                        decoding.as_secs_f32() * 1000.0 / timed as f32,
                        c.encode_us as f32 / 1000.0 / c.frames as f32,
                    );
                }
                if i == 0 {
                    tell(&format!("after {round} changes and back"));
                }
                if ours {
                    let at = Instant::now();
                    now += Duration::from_secs(10);
                    let counters = screen.counters();
                    keeper.look_at(&counters, now);
                    keeper.look_at(&counters, now + Duration::from_secs(5));
                    giving += at.elapsed();
                }
                if i == 0 {
                    tell("  at rest");
                }
            }
        }
        println!("{size} {:.1} ms to give memory back", giving.as_secs_f32() * 1000.0 / 22.0);
        graphics.set_visible(false);
        std::thread::sleep(Duration::from_millis(200));
        let counters = screen.counters();
        keeper.look_at(&counters, now + Duration::from_secs(20));
        keeper.look_at(&counters, now + Duration::from_secs(40));
        tell("the smaller size, with nobody looking");
    }

    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    fn noisy_h264(w: usize, h: usize) -> Vec<Vec<u8>> {
        if (w, h) == (4112, 2658) {
            // More than the encoder can do.
            return vec![include_bytes!("../tests/data/retina.h264").to_vec()];
        }
        let mut encoder = openh264::encoder::Encoder::new().unwrap();
        let mut random = Random(7);
        let blocks: Vec<u8> = (0..w * h / 64 + 999).map(|_| random.below(256) as u8).collect();
        let picture = |n: usize| {
            let rgb: Vec<u8> = (0..w * h)
                .flat_map(|i| {
                    let (x, y) = (i % w / 8, (i / w + n * 24) / 8);
                    [blocks[(y * (w / 8) + x) % blocks.len()], (x * 3) as u8, (y * 5) as u8]
                })
                .collect();
            openh264::formats::YUVBuffer::from_rgb_source(openh264::formats::RgbSliceU8::new(&rgb, (w, h)))
        };
        (0..8)
            .map(|n| {
                if n == 0 {
                    encoder.force_intra_frame();
                }
                encoder.encode(&picture(n)).unwrap().to_vec()
            })
            .collect()
    }

    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    fn noisy_tiles(w: usize, h: usize) -> Vec<u8> {
        use ironrdp_graphics::progressive::{COEFFICIENTS_PER_COMPONENT, encode_first_pass};
        use ironrdp_pdu::codecs::rfx::RfxRectangle;
        use ironrdp_pdu::codecs::rfx::progressive::{
            ComponentCodecQuant, ProgressiveBlock, ProgressiveContextPdu, ProgressiveFrameBeginPdu,
            ProgressiveFrameEndPdu, ProgressiveRegion, ProgressiveSyncPdu, ProgressiveTile, TileSimple,
            encode_progressive_stream,
        };
        let mut random = Random(5);
        let mut samples = [0i16; COEFFICIENTS_PER_COMPONENT];
        // About 2 MB for the whole of 2880 x 1800, as a photo has.
        samples.iter_mut().step_by(64).for_each(|s| *s = random.below(200) as i16 - 100);
        let quant = ComponentCodecQuant::LOSSLESS;
        let mut data = vec![0; 32 * 1024];
        let len = encode_first_pass(&mut samples, &mut data, &quant, &quant, false).unwrap();
        let data = &data[..len];
        let tile = |x_idx, y_idx| {
            ProgressiveTile::Simple(TileSimple {
                quant_idx_y: 0,
                quant_idx_cb: 0,
                quant_idx_cr: 0,
                x_idx,
                y_idx,
                flags: 0,
                y_data: data,
                cb_data: data,
                cr_data: data,
                tail_data: &[],
            })
        };
        let (columns, rows) = (w.div_ceil(64) as u16, h.div_ceil(64) as u16);
        encode_progressive_stream(&[
            ProgressiveBlock::Sync(ProgressiveSyncPdu),
            ProgressiveBlock::Context(ProgressiveContextPdu { context_id: 0, tile_size: 0x40, flags: 0 }),
            ProgressiveBlock::FrameBegin(ProgressiveFrameBeginPdu { frame_index: 0, region_count: 1 }),
            ProgressiveBlock::Region(ProgressiveRegion {
                tile_size: 0x40,
                rects: vec![RfxRectangle { x: 0, y: 0, width: w as u16, height: h as u16 }],
                quant_vals: vec![quant],
                quant_prog_vals: vec![],
                flags: 0,
                tiles: (0..rows).flat_map(|y| (0..columns).map(move |x| (x, y))).map(|(x, y)| tile(x, y)).collect(),
            }),
            ProgressiveBlock::FrameEnd(ProgressiveFrameEndPdu),
        ])
        .unwrap()
    }
}
