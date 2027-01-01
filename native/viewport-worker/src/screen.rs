//! The desktop as the browser should see it, and what of it still has to be sent.
//!
//! The RDP side writes into one framebuffer as fast as the server sends. The
//! encoder looks at it only when the browser has room for another frame, so a
//! slow browser gets fewer frames and never old ones.

use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use rayon::prelude::*;
use serde::Deserialize;

use crate::mask::{Area, Mask, Part};
use crate::proto::{FRAME, Lane, Out, VIDEO};

const TILE: usize = 64;
/// Rectangles stay below this many tiles, so that several cores share the work.
const MAX_RUN: usize = 8;
const MAX_ROWS: usize = 4;
/// How long a part stays unchanged before its blurred version is replaced.
const REFINE_AFTER: Duration = Duration::from_millis(350);
const REFINE_TILES: usize = 48;
/// A browser that stops answering is not sent more than this.
const MAX_INFLIGHT: usize = 12;

/// How a rectangle is packed.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub enum Codec {
    /// Three bytes: one colour for the whole rectangle.
    Fill = 0,
    Png = 1,
    Jpeg = 2,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(default)]
pub struct Quality {
    /// 1 to 100. 100 sends every pixel exactly.
    pub jpeg: u8,
    /// Colour detail of JPEG at full resolution.
    pub full_chroma: bool,
    /// Sends blurred parts again exactly once they stop changing.
    pub refine: bool,
    /// Frames each second, 0 for no limit.
    pub fps: u32,
    /// Lowers quality and frame rate while the line cannot follow.
    pub adaptive: bool,
    /// Passes H.264 of the machine on to a browser that can decode it.
    pub video: bool,
}

impl Default for Quality {
    fn default() -> Self {
        Self { jpeg: 80, full_chroma: false, refine: true, fps: 30, adaptive: true, video: true }
    }
}

#[derive(Default)]
struct Shared {
    width: usize,
    height: usize,
    pixels: Vec<u32>,
    dirty: Vec<bool>,
    any_dirty: bool,
    /// How often the machine changed something, also while nobody looks.
    painted: u64,
    /// What the browser has as video. Here are older pixels then.
    cover: Mask,
    /// Tiles whose pixels the browser does not have from here: video was on them.
    stale: Vec<bool>,
    /// The graphics pipeline draws, and not the session around it.
    pipeline: bool,
    /// Every tile goes out again, whatever was sent before.
    refresh: bool,
    visible: bool,
    quality: Quality,
    inflight: Vec<(u32, Instant, usize)>,
    last_id: u32,
    pace: Pace,
    closed: bool,
}

/// What the acknowledgements say about the line.
#[derive(Default, Clone, Copy)]
struct Pace {
    /// The fastest recent answer, in milliseconds.
    base: f32,
    delay: f32,
    bytes_per_second: f32,
    /// 0 is the quality that was asked for, 4 the most saving.
    saving: u8,
    changed: Option<Instant>,
}

impl Pace {
    fn answered(&mut self, delay: f32, bytes: usize, adaptive: bool, now: Instant) {
        // The base forgets slowly, so that a new route is noticed.
        self.base = if self.base == 0.0 { delay } else { delay.min(self.base * 1.002 + 0.02) };
        self.delay = if self.delay == 0.0 { delay } else { self.delay * 0.8 + delay * 0.2 };
        if bytes > 8 * 1024 {
            let rate = bytes as f32 / (delay.max(1.0) / 1000.0);
            self.bytes_per_second =
                if self.bytes_per_second == 0.0 { rate } else { self.bytes_per_second * 0.8 + rate * 0.2 };
        }
        if !adaptive {
            self.saving = 0;
            return;
        }
        let waiting = self.delay - self.base;
        let since = self.changed.map_or(Duration::MAX, |at| now - at);
        // Down fast, up slow and with a gap between: this is what stops it from swinging.
        if waiting > 160.0 && since > Duration::from_millis(800) && self.saving < 4 {
            self.saving += 1;
            self.changed = Some(now);
        } else if waiting < 50.0 && since > Duration::from_secs(5) && self.saving > 0 {
            self.saving -= 1;
            self.changed = Some(now);
        }
    }

    fn window(&self, fps: u32) -> usize {
        let fps = if fps == 0 { 60.0 } else { fps as f32 };
        let on_the_way = (self.base * fps / 1000.0).ceil() as usize;
        (on_the_way + 1).clamp(2, MAX_INFLIGHT)
    }
}

pub struct Screen {
    /// The machine waits for an answer of the browser.
    pub held: AtomicBool,
    shared: Mutex<Shared>,
    wake: Condvar,
    counters: Mutex<Counters>,
}

#[derive(Default, Clone, Copy)]
pub struct Counters {
    pub frames: u64,
    /// Pictures of the machine, whether or not they reach a browser.
    pub painted: u64,
    /// Those of them that were passed on as H.264.
    pub video: u64,
    pub bytes: u64,
    pub encode_us: u64,
    pub delay_ms: f32,
    pub base_ms: f32,
    pub bytes_per_second: f32,
    pub saving: u8,
    pub inflight: usize,
    /// The size, and whether somebody looks.
    pub desktop: (usize, usize, bool),
    /// The graphics pipeline draws the desktop.
    pub pipeline: bool,
}

/// Says the size of the desktop in the log, once and at each change: it decides
/// what a session takes. It is the size the machine sends, not the one it was
/// asked for. Looked at each second, so a machine that changes it all the time
/// does not fill the log.
pub fn log_size(logged: &mut (usize, usize, bool), now: &Counters) -> bool {
    let (width, height, pipeline) = (now.desktop.0, now.desktop.1, now.pipeline);
    if width == 0 || *logged == (width, height, pipeline) {
        return false;
    }
    *logged = (width, height, pipeline);
    tracing::info!(width, height, pipeline, "desktop size");
    true
}

impl Screen {
    pub fn new(quality: Quality) -> Arc<Self> {
        Arc::new(Self {
            held: AtomicBool::new(false),
            shared: Mutex::new(Shared { quality, visible: true, ..Shared::default() }),
            wake: Condvar::new(),
            counters: Mutex::default(),
        })
    }

    /// Takes a changed region. `buffer` holds exactly its pixels, row by row.
    pub fn update(&self, extent: (usize, usize), left: usize, top: usize, size: (usize, usize), buffer: &[u32]) {
        let mut s = self.shared.lock().unwrap();
        if s.pipeline {
            return;
        }
        if (s.width, s.height) != extent {
            s.resize(extent);
        }
        let (w, h) = size;
        if w == 0 || h == 0 || left + w > s.width || top + h > s.height || buffer.len() < w * h {
            return;
        }
        let stride = s.width;
        for (row, line) in buffer.chunks_exact(w).take(h).enumerate() {
            let at = (top + row) * stride + left;
            s.pixels[at..at + w].copy_from_slice(line);
        }
        s.painted += 1;
        s.touch((left, top, left + w, top + h));
        drop(s);
        self.wake.notify_all();
    }

    /// The graphics pipeline took over with a desktop of this size, or left.
    pub fn pipeline(&self, extent: Option<(usize, usize)>) {
        let mut s = self.shared.lock().unwrap();
        s.pipeline = extent.is_some();
        if let Some(extent) = extent
            && (s.width, s.height) != extent
        {
            s.resize(extent);
            drop(s);
            self.wake.notify_all();
        }
    }

    /// Takes RGBA pixels from the graphics pipeline. `shown` are pixels the
    /// browser has as video already, so they are only kept.
    pub fn paint(&self, area: Area, stride: usize, data: &[u8], shown: bool) {
        let (left, top, right, bottom) = area;
        let mut s = self.shared.lock().unwrap();
        if left >= right || top >= bottom || right > s.width || bottom > s.height {
            return;
        }
        let width = s.width;
        for (y, line) in (top..bottom).zip(data.chunks(stride)) {
            let Some(line) = line.get(..(right - left) * 4) else { return };
            let to = &mut s.pixels[y * width + left..y * width + right];
            for (to, p) in to.iter_mut().zip(line.as_chunks::<4>().0) {
                *to = u32::from_be_bytes([0, p[0], p[1], p[2]]);
            }
        }
        s.painted += 1;
        if !shown {
            s.touch(area);
            drop(s);
            self.wake.notify_all();
        }
    }

    /// Passes a picture on, unless nobody looks, and remembers where it is shown.
    pub fn video(&self, out: &Out, send: bool, codec: Option<&str>, areas: &[Area], data: &[u8]) {
        let mut s = self.shared.lock().unwrap();
        s.painted += 1;
        let columns = s.width.div_ceil(TILE);
        for &(left, top, right, bottom) in areas {
            s.cover.set((left, top, right, bottom), true);
            let tiles = left / TILE..right.min(s.width).div_ceil(TILE);
            for y in top / TILE..bottom.min(s.height).div_ceil(TILE) {
                s.stale[y * columns..][tiles.clone()].fill(true);
            }
        }
        if !send || !s.visible {
            return;
        }
        // Sent under the lock: a picture and the tiles on top of it keep their order.
        let id = s.next_id();
        let name = codec.unwrap_or_default();
        let mut body = Vec::with_capacity(12 + areas.len() * 8 + name.len() + data.len());
        body.extend_from_slice(&id.to_le_bytes());
        for v in [s.width as u16, s.height as u16] {
            body.extend_from_slice(&v.to_le_bytes());
        }
        body.extend_from_slice(&[u8::from(codec.is_some()), name.len() as u8]);
        body.extend_from_slice(&(areas.len() as u16).to_le_bytes());
        for &(left, top, right, bottom) in areas {
            for v in [left, top, right - left, bottom - top] {
                body.extend_from_slice(&(v as u16).to_le_bytes());
            }
        }
        body.extend_from_slice(name.as_bytes());
        body.extend_from_slice(data);
        s.inflight.push((id, Instant::now(), body.len()));
        {
            let mut c = self.counters.lock().unwrap();
            c.frames += 1;
            c.video += 1;
            c.bytes += body.len() as u64;
        }
        out.send(Lane::Graphics, VIDEO, body);
    }

    /// What the browser has as video.
    pub fn covered(&self) -> Vec<Area> {
        self.shared.lock().unwrap().cover.all()
    }

    /// Video ended. With `send`, the pixels here are right and take its place.
    pub fn uncover(&self, send: bool) {
        let mut s = self.shared.lock().unwrap();
        if send {
            for i in 0..s.dirty.len() {
                if s.cover.part(i) != Part::None {
                    s.dirty[i] = true;
                    s.any_dirty = true;
                }
            }
        }
        s.cover.clear();
        drop(s);
        self.wake.notify_all();
    }

    /// Whether the browser answers later than the line explains, and since when
    /// the oldest picture waits for an answer.
    pub fn behind(&self) -> (bool, Duration) {
        let s = self.shared.lock().unwrap();
        (s.inflight.len() > s.pace.window(0), s.inflight.first().map_or(Duration::ZERO, |f| f.1.elapsed()))
    }

    pub fn acknowledge(&self, id: u32) {
        let now = Instant::now();
        let mut s = self.shared.lock().unwrap();
        // An answer covers the frames before it.
        if let Some(i) = s.inflight.iter().position(|f| f.0 == id) {
            let (_, sent, bytes) = s.inflight[i];
            s.inflight.drain(..=i);
            let adaptive = s.quality.adaptive;
            s.pace.answered((now - sent).as_secs_f32() * 1000.0, bytes, adaptive, now);
        }
        drop(s);
        self.wake.notify_all();
    }

    pub fn set_quality(&self, quality: Quality) {
        let mut s = self.shared.lock().unwrap();
        s.quality = quality;
        s.pace.saving = 0;
        s.pace.changed = None;
        drop(s);
        self.wake.notify_all();
    }

    /// A browser came or went. One that came gets the whole desktop.
    pub fn set_visible(&self, visible: bool) {
        let mut s = self.shared.lock().unwrap();
        s.visible = visible;
        s.inflight.clear();
        s.pace = Pace::default();
        if visible {
            s.dirty.fill(true);
            s.any_dirty = !s.dirty.is_empty();
            s.refresh = true;
        }
        drop(s);
        self.wake.notify_all();
    }

    pub fn close(&self) {
        self.shared.lock().unwrap().closed = true;
        self.wake.notify_all();
    }

    pub fn counters(&self) -> Counters {
        let s = self.shared.lock().unwrap();
        let mut c = *self.counters.lock().unwrap();
        c.delay_ms = s.pace.delay;
        c.base_ms = s.pace.base;
        c.bytes_per_second = s.pace.bytes_per_second;
        c.saving = s.pace.saving;
        c.inflight = s.inflight.len();
        c.painted = s.painted;
        c.desktop = (s.width, s.height, s.visible);
        c.pipeline = s.pipeline;
        c
    }

    /// Encodes until the session closes. Runs on a thread of its own.
    pub fn encode(&self, out: &Out) {
        let mut encoder = Encoder::default();
        let mut next_frame = Instant::now();
        loop {
            let mut s = self.shared.lock().unwrap();
            let quality = loop {
                if s.closed {
                    return;
                }
                if !s.visible && encoder.width > 0 {
                    // Nobody looks, and who comes back gets everything anew.
                    encoder = Encoder::default();
                }
                let now = Instant::now();
                let quality = effective(&s.quality, s.pace.saving);
                let room = s.visible && s.width > 0 && s.inflight.len() < s.pace.window(quality.fps);
                let refine_at = if quality.refine && !s.any_dirty { encoder.refine_at() } else { None };
                let due = if s.any_dirty { Some(next_frame) } else { refine_at };
                match due {
                    Some(at) if room && at <= now => break quality,
                    Some(at) if room => s = self.wake.wait_timeout(s, at - now).unwrap().0,
                    _ => s = self.wake.wait(s).unwrap(),
                }
            };
            let started = Instant::now();
            next_frame = match quality.fps {
                0 => started,
                fps => started.max(next_frame + Duration::from_secs(1) / fps),
            };
            let refresh = std::mem::take(&mut s.refresh);
            let refining = !s.any_dirty;
            encoder.take(&mut s, refresh);
            drop(s);

            let rectangles = if refining { encoder.refine() } else { encoder.changed(&quality) };
            if rectangles.is_empty() {
                continue;
            }
            let mut s = self.shared.lock().unwrap();
            if !s.visible || (s.width, s.height) != (encoder.width, encoder.height) {
                continue; // what comes next sends everything
            }
            let rectangles = s.still_shown(rectangles, encoder.cover.version);
            if rectangles.is_empty() {
                continue;
            }
            let id = s.next_id();
            let body = pack(id, encoder.width, encoder.height, refresh, &rectangles);
            let bytes = body.len();
            {
                let mut c = self.counters.lock().unwrap();
                c.frames += 1;
                c.bytes += bytes as u64;
                c.encode_us += started.elapsed().as_micros() as u64;
            }
            s.inflight.push((id, Instant::now(), bytes));
            out.send(Lane::Graphics, FRAME, body);
        }
    }
}

impl Shared {
    fn resize(&mut self, extent: (usize, usize)) {
        (self.width, self.height) = extent;
        self.pixels = vec![0; extent.0 * extent.1];
        self.dirty = vec![true; extent.0.div_ceil(TILE) * extent.1.div_ceil(TILE)];
        self.stale = vec![false; self.dirty.len()];
        self.cover = Mask::new(extent.0, extent.1, self.cover.version + 1);
        self.any_dirty = true;
        self.refresh = true;
    }

    /// Pixels changed here, and go on top of video.
    fn touch(&mut self, area: Area) {
        let (left, top, right, bottom) = area;
        let columns = self.width.div_ceil(TILE);
        for y in top / TILE..bottom.div_ceil(TILE) {
            self.dirty[y * columns..][left / TILE..right.div_ceil(TILE)].fill(true);
        }
        self.cover.set(area, false);
        self.any_dirty = true;
    }

    fn next_id(&mut self) -> u32 {
        self.last_id = self.last_id.wrapping_add(1);
        self.last_id
    }

    /// Takes out what video went over while it was encoded. What was next to
    /// the video comes again with the next frame.
    fn still_shown(&mut self, mut rectangles: Vec<Rectangle>, version: u64) -> Vec<Rectangle> {
        if self.cover.version == version {
            return rectangles;
        }
        let columns = self.width.div_ceil(TILE);
        rectangles.retain(|r| {
            let (left, top) = (usize::from(r.x), usize::from(r.y));
            let (right, bottom) = (left + usize::from(r.w), top + usize::from(r.h));
            if !self.cover.touches((left, top, right, bottom)) {
                return true;
            }
            for y in top / TILE..bottom.div_ceil(TILE) {
                self.dirty[y * columns..][left / TILE..right.div_ceil(TILE)].fill(true);
                self.stale[y * columns..][left / TILE..right.div_ceil(TILE)].fill(true);
            }
            self.any_dirty = true;
            false
        });
        rectangles
    }
}

fn effective(asked: &Quality, saving: u8) -> Quality {
    let mut q = asked.clone();
    if saving > 0 {
        let saving = u32::from(saving);
        q.jpeg = u32::from(q.jpeg).min(90).saturating_sub(saving * 13).max(30) as u8;
        q.full_chroma = false;
        let fps = if q.fps == 0 { 60 } else { q.fps };
        q.fps = (fps * (10 - saving * 2) / 10).max(5);
    }
    q
}

struct Rectangle {
    x: u16,
    y: u16,
    w: u16,
    h: u16,
    codec: Codec,
    data: Vec<u8>,
}

/// Frame: id u32, width u16, height u16, flags u8, spare u8, count u16, then for
/// each rectangle x, y, w, h as u16, codec u8, length u32, data.
fn pack(id: u32, width: usize, height: usize, refresh: bool, rectangles: &[Rectangle]) -> Vec<u8> {
    let size: usize = rectangles.iter().map(|r| 13 + r.data.len()).sum();
    let mut body = Vec::with_capacity(12 + size);
    body.extend_from_slice(&id.to_le_bytes());
    body.extend_from_slice(&(width as u16).to_le_bytes());
    body.extend_from_slice(&(height as u16).to_le_bytes());
    body.extend_from_slice(&[u8::from(refresh), 0]);
    body.extend_from_slice(&(rectangles.len() as u16).to_le_bytes());
    for r in rectangles {
        for v in [r.x, r.y, r.w, r.h] {
            body.extend_from_slice(&v.to_le_bytes());
        }
        body.push(r.codec as u8);
        body.extend_from_slice(&(r.data.len() as u32).to_le_bytes());
        body.extend_from_slice(&r.data);
    }
    body
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Class {
    Clean,
    Exact,
    Photo,
}

/// The encoder's own copy of the desktop: what the browser has.
#[derive(Default)]
struct Encoder {
    width: usize,
    height: usize,
    sent: Vec<u32>,
    class: Vec<Class>,
    /// When a tile was last sent blurred.
    blurred: Vec<Option<Instant>>,
    /// What the browser had as video when the tiles were taken.
    cover: Mask,
    /// The parts of tiles next to video.
    edges: Vec<Area>,
}

impl Encoder {
    fn columns(&self) -> usize {
        self.width.div_ceil(TILE)
    }

    /// Copies the changed tiles and drops those that hold what was sent before.
    fn take(&mut self, s: &mut Shared, refresh: bool) {
        if (self.width, self.height) != (s.width, s.height) {
            (self.width, self.height) = (s.width, s.height);
            self.sent = vec![0; s.pixels.len()];
            self.blurred = vec![None; s.dirty.len()];
        }
        self.class.clear();
        self.class.resize(s.dirty.len(), Class::Clean);
        self.edges.clear();
        if self.cover.version != s.cover.version {
            self.cover.clone_from(&s.cover);
            for (i, blurred) in self.blurred.iter_mut().enumerate() {
                if blurred.is_some() && self.cover.part(i) != Part::None {
                    *blurred = None;
                }
            }
        }
        if !s.any_dirty {
            return;
        }
        s.any_dirty = false;
        let columns = self.columns();
        for (i, dirty) in s.dirty.iter_mut().enumerate() {
            if !std::mem::take(dirty) {
                continue;
            }
            let (x, y) = (i % columns * TILE, i / columns * TILE);
            let w = TILE.min(self.width - x);
            let part = self.cover.part(i);
            if part == Part::All {
                continue; // stays stale, for when the video is gone
            }
            let mut changed = refresh || s.stale[i];
            s.stale[i] = part != Part::None;
            for row in y..(y + TILE).min(self.height) {
                let at = row * self.width + x;
                let (new, old) = (&s.pixels[at..at + w], &mut self.sent[at..at + w]);
                if new != old {
                    old.copy_from_slice(new);
                    changed = true;
                }
            }
            if changed && part == Part::None {
                self.class[i] = Class::Exact;
            } else if changed {
                self.edges.extend(self.cover.areas(i, false));
            }
        }
    }

    fn changed(&mut self, quality: &Quality) -> Vec<Rectangle> {
        let now = Instant::now();
        if quality.jpeg < 100 {
            let (columns, sent, width, height) = (self.columns(), &self.sent, self.width, self.height);
            self.class.par_iter_mut().enumerate().filter(|(_, c)| **c != Class::Clean).for_each(|(i, class)| {
                if photo_like(sent, width, height, i % columns * TILE, i / columns * TILE) {
                    *class = Class::Photo;
                }
            });
        }
        for (class, blurred) in self.class.iter().zip(&mut self.blurred) {
            match class {
                Class::Clean => {}
                Class::Exact => *blurred = None,
                Class::Photo => *blurred = Some(now),
            }
        }
        self.encode(quality)
    }

    fn refine_at(&self) -> Option<Instant> {
        self.blurred.iter().flatten().min().map(|at| *at + REFINE_AFTER)
    }

    fn refine(&mut self) -> Vec<Rectangle> {
        let now = Instant::now();
        let mut left = REFINE_TILES;
        for (class, blurred) in self.class.iter_mut().zip(&mut self.blurred) {
            if left > 0 && blurred.is_some_and(|at| at + REFINE_AFTER <= now) {
                *class = Class::Exact;
                *blurred = None;
                left -= 1;
            }
        }
        self.encode(&Quality { jpeg: 100, ..Quality::default() })
    }

    fn encode(&self, quality: &Quality) -> Vec<Rectangle> {
        let mut areas: Vec<(Area, Class)> = merge(&self.class, self.columns())
            .into_iter()
            .map(|(x, y, w, h, class)| {
                let (right, bottom) = (((x + w) * TILE).min(self.width), ((y + h) * TILE).min(self.height));
                ((x * TILE, y * TILE, right, bottom), class)
            })
            .collect();
        areas.extend(self.edges.iter().map(|a| (*a, Class::Exact)));
        areas
            .into_par_iter()
            .map(|((x, y, right, bottom), class)| {
                let (w, h) = (right - x, bottom - y);
                let mut pixels = Vec::with_capacity(w * h);
                for row in y..bottom {
                    pixels.extend_from_slice(&self.sent[row * self.width + x..][..w]);
                }
                let (codec, data) = match class {
                    Class::Photo => (Codec::Jpeg, jpeg(&pixels, w, h, quality)),
                    _ => exact(&pixels, w, h),
                };
                Rectangle { x: x as u16, y: y as u16, w: w as u16, h: h as u16, codec, data }
            })
            .collect()
    }
}

/// Joins neighbouring tiles of one class into rectangles.
fn merge(class: &[Class], columns: usize) -> Vec<(usize, usize, usize, usize, Class)> {
    let mut done = vec![false; class.len()];
    let mut found = Vec::new();
    for i in 0..class.len() {
        let kind = class[i];
        if done[i] || kind == Class::Clean {
            continue;
        }
        let (x, y) = (i % columns, i / columns);
        let free = |done: &[bool], at: usize| class[at] == kind && !done[at];
        let mut w = 1;
        while w < MAX_RUN && x + w < columns && free(&done, i + w) {
            w += 1;
        }
        let mut h = 1;
        while h < MAX_ROWS && (y + h) * columns < class.len() && (0..w).all(|k| free(&done, i + h * columns + k)) {
            h += 1;
        }
        for row in 0..h {
            done[i + row * columns..][..w].fill(true);
        }
        found.push((x, y, w, h, kind));
    }
    found
}

/// Text and controls repeat the pixel to their left most of the time. Photos,
/// video and gradients do not, and only those lose nothing the eye sees.
fn photo_like(pixels: &[u32], width: usize, height: usize, x: usize, y: usize) -> bool {
    let w = TILE.min(width - x);
    let (mut same, mut total) = (0usize, 0usize);
    for row in (y..(y + TILE).min(height)).step_by(2) {
        let line = &pixels[row * width + x..][..w];
        same += line.windows(2).filter(|p| p[0] == p[1]).count();
        total += w - 1;
    }
    total > 128 && same * 100 < total * 40
}

fn exact(pixels: &[u32], w: usize, h: usize) -> (Codec, Vec<u8>) {
    let rgb = |p: u32| [(p >> 16) as u8, (p >> 8) as u8, p as u8];
    if pixels.iter().all(|p| *p == pixels[0]) {
        return (Codec::Fill, rgb(pixels[0]).to_vec());
    }
    let mut data = Vec::with_capacity(pixels.len() / 2);
    let mut encoder = png::Encoder::new(&mut data, w as u32, h as u32);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let body = match palette(pixels) {
        Some((colours, indexes)) => {
            encoder.set_color(png::ColorType::Indexed);
            encoder.set_palette(colours.iter().flat_map(|p| rgb(*p)).collect::<Vec<u8>>());
            encoder.set_filter(png::Filter::NoFilter);
            indexes
        }
        None => {
            encoder.set_color(png::ColorType::Rgb);
            pixels.iter().flat_map(|p| rgb(*p)).collect()
        }
    };
    let mut writer = encoder.write_header().expect("writing to memory");
    writer.write_image_data(&body).expect("writing to memory");
    writer.finish().expect("writing to memory");
    (Codec::Png, data)
}

/// Up to 256 colours and an index for each pixel. One byte a pixel packs faster
/// and smaller than three.
fn palette(pixels: &[u32]) -> Option<(Vec<u32>, Vec<u8>)> {
    const SLOTS: usize = 1024;
    let mut table = [(u32::MAX, 0u8); SLOTS];
    let mut colours = Vec::with_capacity(256);
    let mut indexes = Vec::with_capacity(pixels.len());
    let (mut last, mut last_index) = (u32::MAX, 0u8);
    for &p in pixels {
        if p != last {
            let mut slot = (p.wrapping_mul(0x9E37_79B1) >> 22) as usize;
            loop {
                if table[slot].0 == p {
                    break;
                }
                if table[slot].0 == u32::MAX {
                    if colours.len() == 256 {
                        return None;
                    }
                    table[slot] = (p, colours.len() as u8);
                    colours.push(p);
                    break;
                }
                slot = (slot + 1) % SLOTS;
            }
            (last, last_index) = table[slot];
        }
        indexes.push(last_index);
    }
    Some((colours, indexes))
}

fn jpeg(pixels: &[u32], w: usize, h: usize, quality: &Quality) -> Vec<u8> {
    let mut data = Vec::with_capacity(pixels.len() / 4);
    let mut encoder = jpeg_encoder::Encoder::new(&mut data, quality.jpeg);
    encoder.set_sampling_factor(if quality.full_chroma {
        jpeg_encoder::SamplingFactor::R_4_4_4
    } else {
        jpeg_encoder::SamplingFactor::R_4_2_0
    });
    let bytes: Vec<u8> = pixels.iter().flat_map(|p| p.to_le_bytes()).collect();
    encoder.encode(&bytes, w as u16, h as u16, jpeg_encoder::ColorType::Bgra).expect("writing to memory");
    data
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn read_u16(b: &[u8], at: usize) -> usize {
        u16::from_le_bytes([b[at], b[at + 1]]) as usize
    }

    /// Draws the frames as a browser does.
    pub fn draw(canvas: &mut Vec<u32>, frame: &[u8]) -> usize {
        let (width, height, count) = (read_u16(frame, 4), read_u16(frame, 6), read_u16(frame, 10));
        canvas.resize(width * height, 0);
        let mut at = 12;
        for _ in 0..count {
            let (x, y, w, h) =
                (read_u16(frame, at), read_u16(frame, at + 2), read_u16(frame, at + 4), read_u16(frame, at + 6));
            let codec = frame[at + 8];
            let len = u32::from_le_bytes(frame[at + 9..at + 13].try_into().unwrap()) as usize;
            let data = &frame[at + 13..at + 13 + len];
            at += 13 + len;
            let rgb: Vec<u8> = match codec {
                0 => data.repeat(w * h),
                1 => {
                    let mut decoder = png::Decoder::new(std::io::Cursor::new(data));
                    decoder.set_transformations(png::Transformations::EXPAND);
                    let mut reader = decoder.read_info().unwrap();
                    let mut buffer = vec![0; reader.output_buffer_size().unwrap()];
                    reader.next_frame(&mut buffer).unwrap();
                    buffer
                }
                _ => continue,
            };
            for (i, p) in rgb.as_chunks::<3>().0.iter().enumerate() {
                canvas[(y + i / w) * width + x + i % w] =
                    u32::from(p[0]) << 16 | u32::from(p[1]) << 8 | u32::from(p[2]);
            }
        }
        assert_eq!(at, frame.len());
        count
    }

    fn frame(encoder: &mut Encoder, shared: &mut Shared, refresh: bool, quality: &Quality) -> Vec<u8> {
        encoder.take(shared, refresh);
        let rectangles = encoder.changed(quality);
        pack(1, encoder.width, encoder.height, refresh, &rectangles)
    }

    fn noise(n: usize) -> Vec<u32> {
        let mut state = 1u32;
        (0..n)
            .map(|_| {
                state = state.wrapping_mul(1_103_515_245).wrapping_add(12345);
                state >> 8
            })
            .collect()
    }

    pub const EXACT: Quality =
        Quality { jpeg: 100, full_chroma: true, refine: true, fps: 0, adaptive: false, video: true };

    #[test]
    fn the_size_is_logged_once_and_at_each_change() {
        let (screen, mut logged) = (Screen::new(Quality::default()), (0, 0, false));
        let mut look = || log_size(&mut logged, &screen.counters());
        assert!(!look(), "no desktop yet");
        screen.update((64, 32), 0, 0, (1, 1), &[0]);
        assert!(look());
        screen.paint((0, 0, 1, 1), 4, &[0; 4], false);
        screen.set_visible(false);
        assert!(!look(), "the same size");
        screen.pipeline(Some((64, 32)));
        assert!(look(), "drawn another way");
        screen.pipeline(Some((128, 32)));
        assert!(look(), "another size");
        assert!(!look());
    }

    #[test]
    fn exact_frames_rebuild_the_desktop() {
        let screen = Screen::new(EXACT);
        let (w, h) = (300, 200);
        let mut desktop: Vec<u32> = (0..w * h).map(|i| if i % 7 == 0 { 0x112233 } else { 0xffffff }).collect();
        screen.update((w, h), 0, 0, (w, h), &desktop);
        let mut encoder = Encoder::default();
        let mut canvas = Vec::new();
        let mut shared = screen.shared.lock().unwrap();
        draw(&mut canvas, &frame(&mut encoder, &mut shared, true, &EXACT));
        assert!(canvas == desktop);
        drop(shared);

        let patch = noise(50 * 40);
        for row in 0..40 {
            desktop[(row + 100) * w + 200..][..50].copy_from_slice(&patch[row * 50..][..50]);
        }
        screen.update((w, h), 200, 100, (50, 40), &patch);
        let mut shared = screen.shared.lock().unwrap();
        let sent = draw(&mut canvas, &frame(&mut encoder, &mut shared, false, &EXACT));
        assert!(canvas == desktop);
        assert!(sent <= 2, "only the changed part is sent, got {sent}");
    }

    #[test]
    fn unchanged_pixels_are_not_sent_again() {
        let screen = Screen::new(EXACT);
        let desktop = noise(128 * 128);
        screen.update((128, 128), 0, 0, (128, 128), &desktop);
        let mut encoder = Encoder::default();
        frame(&mut encoder, &mut screen.shared.lock().unwrap(), true, &EXACT);
        screen.update((128, 128), 0, 0, (128, 128), &desktop);
        let again = frame(&mut encoder, &mut screen.shared.lock().unwrap(), false, &EXACT);
        assert_eq!(draw(&mut Vec::new(), &again), 0);
    }

    #[test]
    fn blurred_parts_become_exact() {
        let lossy = Quality::default();
        let screen = Screen::new(lossy.clone());
        let desktop = noise(128 * 64);
        screen.update((128, 64), 0, 0, (128, 64), &desktop);
        let mut encoder = Encoder::default();
        frame(&mut encoder, &mut screen.shared.lock().unwrap(), true, &lossy);
        assert!(encoder.refine_at().is_some());
        std::thread::sleep(REFINE_AFTER);
        encoder.take(&mut screen.shared.lock().unwrap(), false);
        let rectangles = encoder.refine();
        let mut canvas = Vec::new();
        draw(&mut canvas, &pack(2, 128, 64, false, &rectangles));
        assert!(canvas == desktop);
        assert!(encoder.refine_at().is_none());
    }

    #[test]
    fn updates_outside_the_desktop_are_ignored() {
        let screen = Screen::new(EXACT);
        screen.update((10, 10), 5, 5, (10, 10), &[0; 100]);
        assert!(screen.shared.lock().unwrap().pixels.iter().all(|p| *p == 0));
    }

    #[test]
    fn saving_follows_the_line_without_swinging() {
        let mut pace = Pace::default();
        let mut now = Instant::now();
        let mut changes = 0;
        let mut feed = |delay: f32, seconds: u32, pace: &mut Pace| {
            for _ in 0..seconds * 20 {
                now += Duration::from_millis(50);
                let before = pace.saving;
                pace.answered(delay, 50_000, true, now);
                changes += u32::from(before != pace.saving);
            }
        };
        feed(20.0, 5, &mut pace);
        assert_eq!(pace.saving, 0);
        feed(400.0, 10, &mut pace);
        assert_eq!(pace.saving, 4);
        feed(25.0, 60, &mut pace);
        assert_eq!(pace.saving, 0);
        assert_eq!(changes, 8);
    }

    #[test]
    #[ignore = "a measurement, run with --release --ignored --nocapture"]
    fn measure() {
        for (name, (w, h)) in [("1080p", (1920, 1080)), ("1440p", (2560, 1440)), ("4K", (3840, 2160))] {
            let text: Vec<u32> =
                (0..w * h).map(|i| if (i / w) % 18 < 11 && noise_at(i / 3) { 0x202020 } else { 0xffffff }).collect();
            let photo: Vec<u32> = (0..w * h)
                .map(|i| {
                    let (x, y) = (i % w, i / w);
                    let v = |f: f32| ((x as f32 / f).sin() * (y as f32 / f).cos() * 100.0 + 128.0) as u32 & 0xff;
                    v(90.0) << 16 | v(60.0) << 8 | (v(40.0) ^ (i as u32 & 3))
                })
                .collect();
            for (kind, pixels) in [("text", &text), ("photo", &photo)] {
                let quality = Quality::default();
                let screen = Screen::new(quality.clone());
                screen.update((w, h), 0, 0, (w, h), pixels);
                let mut encoder = Encoder::default();
                let started = Instant::now();
                let mut bytes = 0;
                for _ in 0..10 {
                    let mut shared = screen.shared.lock().unwrap();
                    shared.any_dirty = true;
                    shared.dirty.fill(true);
                    bytes = frame(&mut encoder, &mut shared, true, &quality).len();
                }
                println!(
                    "{name} {kind}: {:.1} ms a full frame, {} KiB",
                    started.elapsed().as_secs_f32() * 100.0,
                    bytes / 1024
                );
            }
        }
    }

    /// The screen of a Mac with every pixel has more than level 5.2 of H.264
    /// allows, and OpenH264 as it is published refuses it.
    #[test]
    fn a_desktop_of_eleven_million_pixels_is_decoded() {
        let mut decoder = ironrdp_client::h264::H264DecoderFactory::platform_default().unwrap().create().unwrap();
        let picture = decoder.decode_yuv420(include_bytes!("../tests/data/retina.h264")).unwrap();
        assert_eq!((picture.width(), picture.height()), (4112, 2658));
        let light = |x: usize, y: usize| picture.luma_row(y).unwrap()[x];
        assert!(light(4050, 2550) > 220, "the white square in the last slice, got {}", light(4050, 2550));
        assert!((110..140).contains(&light(100, 100)), "the grey around it, got {}", light(100, 100));
    }

    /// Splits an Annex B stream before each picture.
    fn pictures(stream: &[u8]) -> Vec<&[u8]> {
        let starts: Vec<usize> = (0..stream.len() - 4).filter(|&i| stream[i..i + 3] == [0, 0, 1]).collect();
        let (mut cuts, mut shown) = (vec![0], false);
        for &i in &starts {
            let kind = stream[i + 3] & 31;
            let first = kind <= 5 && stream[i + 4] & 0x80 != 0;
            if shown && (kind > 5 || first) {
                cuts.push(i);
                shown = false;
            }
            shown |= kind <= 5;
        }
        cuts.push(stream.len());
        cuts.windows(2).map(|c| &stream[c[0]..c[1]]).collect()
    }

    #[test]
    #[ignore = "a measurement, VIEWPORT_H264 names an Annex B file; run with --release --ignored --nocapture"]
    fn measure_h264() {
        let stream = std::fs::read(std::env::var("VIEWPORT_H264").unwrap()).unwrap();
        let mut decoder = ironrdp_client::h264::H264DecoderFactory::platform_default().unwrap().create().unwrap();
        let mut picture = ironrdp_egfx::decode::Yuv420Frame::default();
        let screen = Screen::new(Quality::default());
        let mut encoder = Encoder::default();
        let (mut times, mut bytes, mut n) = ([0f32; 5], 0, 0f32);
        for unit in pictures(&stream) {
            let mut at = Instant::now();
            let mut lap = |i: usize| {
                times[i] += at.elapsed().as_secs_f32() * 1000.0;
                at = Instant::now();
            };
            decoder.decode_yuv420_into(unit, &mut picture).unwrap();
            lap(0);
            let rgba = picture.to_rgba();
            lap(1);
            let packed: Vec<u32> =
                rgba.data().as_chunks::<4>().0.iter().map(|p| u32::from_be_bytes([0, p[0], p[1], p[2]])).collect();
            lap(2);
            let extent = (rgba.width() as usize, rgba.height() as usize);
            screen.update(extent, 0, 0, extent, &packed);
            lap(3);
            bytes += frame(&mut encoder, &mut screen.shared.lock().unwrap(), false, &Quality::default()).len();
            lap(4);
            n += 1.0;
        }
        let t = times.map(|t| t / n);
        println!(
            "{n} frames: decode {:.1} convert {:.1} pack {:.1} copy {:.1} encode {:.1} ms, {} KiB",
            t[0],
            t[1],
            t[2],
            t[3],
            t[4],
            bytes / 1024 / n as usize
        );
    }

    fn noise_at(i: usize) -> bool {
        (i as u32).wrapping_mul(0x9E37_79B1) >> 31 == 1
    }
}
