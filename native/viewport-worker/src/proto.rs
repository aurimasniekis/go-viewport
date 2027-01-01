//! Messages between the worker and the ViewPort server.
//!
//! A message on the pipe is a little endian `u32` length, a type byte and the
//! payload. The length counts the type byte. The server passes graphics, cursor
//! and audio on to the browser without looking inside, so their layout is also
//! the layout on the WebSocket. See docs/transport.md.

use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::sync::{Arc, Condvar, Mutex};

use serde::Serialize;

/// Raised with every incompatible change. The server refuses another version.
pub const PROTOCOL: u32 = 1;

/// The largest message either side accepts.
pub const MAX_MESSAGE: usize = 32 * 1024 * 1024;

// Worker to server.
pub const HELLO: u8 = 0x01;
pub const STATE: u8 = 0x02;
pub const ERROR: u8 = 0x03;
pub const FRAME: u8 = 0x10;
pub const CURSOR: u8 = 0x11;
pub const VIDEO: u8 = 0x12;
pub const CLIP_TEXT: u8 = 0x20;
pub const CLIP_FILES: u8 = 0x21;
pub const FILE_DATA: u8 = 0x22;
pub const FILE_WANT: u8 = 0x23;
pub const AUDIO: u8 = 0x30;
pub const STATS: u8 = 0x40;
pub const LOCKS: u8 = 0x41;

// Server to worker.
pub const START: u8 = 0x81;
pub const INPUT: u8 = 0x82;
pub const RESIZE: u8 = 0x83;
pub const ACK: u8 = 0x84;
pub const QUALITY: u8 = 0x85;
pub const VIEW: u8 = 0x86;
pub const DECODES: u8 = 0x87;
pub const CLOSE: u8 = 0x8f;
pub const SEND_TEXT: u8 = 0x90;
pub const SEND_FILES: u8 = 0x91;
pub const FILE_READ: u8 = 0x92;
pub const FILE_GIVE: u8 = 0x93;

/// Reads one message. `None` is the end of the input.
pub fn read(input: &mut impl Read) -> io::Result<Option<(u8, Vec<u8>)>> {
    let mut head = [0u8; 4];
    match input.read_exact(&mut head) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let len = u32::from_le_bytes(head) as usize;
    if len == 0 || len > MAX_MESSAGE {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "message length out of range"));
    }
    let mut kind = [0u8; 1];
    input.read_exact(&mut kind)?;
    let mut body = vec![0u8; len - 1];
    input.read_exact(&mut body)?;
    Ok(Some((kind[0], body)))
}

/// How soon a message leaves when several wait.
#[derive(Clone, Copy)]
pub enum Lane {
    /// State, errors, cursor and clipboard.
    Control = 0,
    /// The desktop. The acknowledgements of the browser bound it.
    Graphics = 1,
    Audio = 2,
    /// File contents. The requests of the server bound it.
    Files = 3,
}

const LANES: usize = 4;

/// The most sound that waits. Sound that comes too late is worth nothing.
const AUDIO_BACKLOG: usize = 256 * 1024;

#[derive(Default)]
struct Queue {
    lanes: [VecDeque<(u8, Vec<u8>)>; LANES],
    bytes: [usize; LANES],
    closed: bool,
    idle: bool,
}

/// The way out: a writer thread that takes the most urgent message first.
#[derive(Clone)]
pub struct Out(Arc<(Mutex<Queue>, Condvar)>);

impl std::fmt::Debug for Out {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Out")
    }
}

impl Out {
    /// Starts the writer. When the pipe breaks the server is gone, and so is
    /// the reason for this process.
    pub fn start(mut to: impl Write + Send + 'static) -> Self {
        let out = Self(Arc::new((Mutex::default(), Condvar::new())));
        let own = out.clone();
        std::thread::Builder::new()
            .name("writer".into())
            .spawn(move || {
                while let Some((kind, body)) = own.next() {
                    let len = (body.len() + 1) as u32;
                    let mut head = [0u8; 5];
                    head[..4].copy_from_slice(&len.to_le_bytes());
                    head[4] = kind;
                    if to.write_all(&head).and_then(|()| to.write_all(&body)).and_then(|()| to.flush()).is_err() {
                        std::process::exit(0);
                    }
                }
            })
            .expect("the writer thread starts");
        out
    }

    fn next(&self) -> Option<(u8, Vec<u8>)> {
        let (queue, wake) = &*self.0;
        let mut q = queue.lock().unwrap();
        loop {
            for lane in 0..LANES {
                if let Some(message) = q.lanes[lane].pop_front() {
                    q.bytes[lane] -= message.1.len();
                    q.idle = false;
                    return Some(message);
                }
            }
            q.idle = true;
            wake.notify_all();
            if q.closed {
                return None;
            }
            q = wake.wait(q).unwrap();
        }
    }

    pub fn send(&self, lane: Lane, kind: u8, body: Vec<u8>) {
        let (queue, wake) = &*self.0;
        let mut q = queue.lock().unwrap();
        let i = lane as usize;
        if matches!(lane, Lane::Audio) && q.bytes[i] > AUDIO_BACKLOG {
            q.lanes[i].clear();
            q.bytes[i] = 0;
        }
        q.bytes[i] += body.len();
        q.lanes[i].push_back((kind, body));
        q.idle = false;
        wake.notify_all();
    }

    pub fn json(&self, kind: u8, value: &impl Serialize) {
        self.send(Lane::Control, kind, serde_json::to_vec(value).expect("messages are serializable"));
    }

    /// A way out that nobody empties, to look at what waits.
    #[cfg(test)]
    pub fn held() -> Self {
        Self(Arc::default())
    }

    #[cfg(test)]
    pub fn waiting(&self, lane: Lane) -> Vec<Vec<u8>> {
        self.0.0.lock().unwrap().lanes[lane as usize].iter().map(|(_, body)| body.clone()).collect()
    }

    /// Waits until everything is written, so the last error reaches the server.
    pub fn finish(&self) {
        let (queue, wake) = &*self.0;
        let mut q = queue.lock().unwrap();
        q.closed = true;
        wake.notify_all();
        while !(q.idle && q.lanes.iter().all(VecDeque::is_empty)) {
            let (next, timeout) = wake.wait_timeout(q, std::time::Duration::from_secs(2)).unwrap();
            q = next;
            if timeout.timed_out() {
                return;
            }
        }
    }
}

/// Reads little endian numbers from a payload and never past its end.
pub struct Cursor<'a>(pub &'a [u8]);

impl<'a> Cursor<'a> {
    pub fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let (head, tail) = self.0.split_at_checked(n)?;
        self.0 = tail;
        Some(head)
    }
    pub fn u8(&mut self) -> Option<u8> {
        self.take(1).map(|b| b[0])
    }
    pub fn u16(&mut self) -> Option<u16> {
        self.take(2).map(|b| u16::from_le_bytes([b[0], b[1]]))
    }
    pub fn u32(&mut self) -> Option<u32> {
        self.take(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }
    pub fn u64(&mut self) -> Option<u64> {
        self.take(8).map(|b| u64::from_le_bytes(b.try_into().unwrap()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_it_wrote() {
        let mut wire = Vec::new();
        wire.extend_from_slice(&4u32.to_le_bytes());
        wire.push(ACK);
        wire.extend_from_slice(b"abc");
        let mut input = wire.as_slice();
        assert_eq!(read(&mut input).unwrap(), Some((ACK, b"abc".to_vec())));
        assert_eq!(read(&mut input).unwrap(), None);
    }

    #[test]
    fn refuses_a_length_out_of_range() {
        for len in [0u32, MAX_MESSAGE as u32 + 1] {
            assert!(read(&mut len.to_le_bytes().as_slice()).is_err());
        }
    }

    #[test]
    fn cursor_stops_at_the_end() {
        let mut c = Cursor(&[1, 2, 3]);
        assert_eq!(c.u16(), Some(0x0201));
        assert_eq!(c.u16(), None);
        assert_eq!(c.u8(), Some(3));
    }
}
