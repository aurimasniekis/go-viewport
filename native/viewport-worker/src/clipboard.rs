//! Clipboard text and files, in the directions the server allowed.
//!
//! File contents never rest here. The remote machine asks for a piece, the
//! server is asked for that piece, and the other way round.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use ironrdp_client::rdp::RdpInputSender;
use ironrdp_cliprdr::backend::{ClipboardMessage, CliprdrBackend, CliprdrBackendFactory};
use ironrdp_cliprdr::pdu::{
    ClipboardFileAttributes, ClipboardFormat, ClipboardFormatId, ClipboardFormatName, ClipboardGeneralCapabilityFlags,
    FileContentsFlags, FileContentsRequest, FileContentsResponse, FileDescriptor, FormatDataRequest,
    FormatDataResponse, LockDataId, OwnedFormatDataResponse,
};
use ironrdp_core::impl_as_any;
use serde::{Deserialize, Serialize};

use crate::proto::{CLIP_FILES, CLIP_TEXT, FILE_DATA, FILE_WANT, Lane, Out};

/// The largest piece of a file in one answer.
const MAX_PIECE: u32 = 1024 * 1024;
/// Requests of the remote machine that may wait for the server.
const MAX_WAITING: usize = 64;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Rules {
    /// Text from the browser to the remote machine.
    pub send_text: bool,
    /// Text from the remote machine to the browser.
    pub receive_text: bool,
    pub send_files: bool,
    pub receive_files: bool,
    pub max_text: usize,
}

impl Rules {
    pub fn any(&self) -> bool {
        self.send_text || self.receive_text || self.send_files || self.receive_files
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct File {
    pub index: u32,
    pub name: String,
    /// Folders inside the copied selection, with `/` between them.
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default)]
    pub folder: bool,
}

#[derive(Serialize)]
struct FileList<'a> {
    id: u32,
    files: &'a [File],
}

#[derive(Deserialize)]
pub struct Offer {
    pub id: u32,
    pub files: Vec<File>,
}

#[derive(Default)]
struct State {
    input: Option<RdpInputSender>,
    ready: bool,
    text: Option<String>,
    offer: Option<Offer>,
    /// The number of the current list of remote files, and its lock.
    list: u32,
    lock: Option<u32>,
    files: Vec<File>,
    /// Requests of the remote machine, by the number the server answers with.
    wanted: HashMap<u32, (u32, u32)>,
    next: u32,
}

/// Shared between the channel, which IronRDP owns, and the messages of the server.
#[derive(Clone)]
pub struct Clipboard {
    rules: Rules,
    out: Out,
    state: Arc<Mutex<State>>,
}

impl std::fmt::Debug for Clipboard {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Clipboard")
    }
}

impl_as_any!(Clipboard);

impl Clipboard {
    pub fn new(rules: Rules, out: Out) -> Self {
        Self { rules, out, state: Arc::default() }
    }

    pub fn connect(&self, input: RdpInputSender) {
        self.state.lock().unwrap().input = Some(input);
    }

    fn post(state: &State, message: ClipboardMessage) {
        if let Some(input) = &state.input {
            let _ = input.send_clipboard(message);
        }
    }

    /// Tells the remote machine what the browser has. The latest one wins.
    fn announce(state: &State) {
        if !state.ready {
            return;
        }
        if let Some(offer) = &state.offer {
            let files = offer.files.iter().map(describe).collect();
            Self::post(state, ClipboardMessage::SendInitiateFileCopy(files));
        } else {
            let formats = match state.text {
                Some(_) => vec![ClipboardFormat::new(ClipboardFormatId::CF_UNICODETEXT)],
                None => Vec::new(),
            };
            Self::post(state, ClipboardMessage::SendInitiateCopy(formats));
        }
    }

    pub fn send_text(&self, text: String) {
        if !self.rules.send_text || text.len() > self.rules.max_text {
            return;
        }
        let mut s = self.state.lock().unwrap();
        s.text = Some(text);
        s.offer = None;
        Self::announce(&s);
    }

    pub fn send_files(&self, offer: Offer) {
        if !self.rules.send_files {
            return;
        }
        let mut s = self.state.lock().unwrap();
        s.offer = (!offer.files.is_empty()).then_some(offer);
        s.text = None;
        Self::announce(&s);
    }

    /// The server wants a piece of a remote file.
    pub fn read(&self, stream: u32, list: u32, index: u32, offset: u64, len: u32) {
        let s = self.state.lock().unwrap();
        let file = s.files.iter().find(|f| list == s.list && f.index == index && !f.folder);
        let Some(file) = file.filter(|_| self.rules.receive_files && len != 0 && len <= MAX_PIECE) else {
            drop(s);
            self.answer(stream, None);
            return;
        };
        // A request that goes past the end is refused as a whole.
        let len = file.size.map_or(len, |size| size.saturating_sub(offset).min(len.into()) as u32);
        if len == 0 {
            drop(s);
            self.answer(stream, Some(&[]));
            return;
        }
        let request = FileContentsRequest {
            stream_id: stream,
            index: index as i32,
            flags: FileContentsFlags::RANGE,
            position: offset,
            requested_size: len,
            data_id: s.lock,
        };
        Self::post(&s, ClipboardMessage::SendFileContentsRequest(request));
    }

    fn answer(&self, stream: u32, data: Option<&[u8]>) {
        let mut body = Vec::with_capacity(5 + data.map_or(0, <[u8]>::len));
        body.extend_from_slice(&stream.to_le_bytes());
        body.push(u8::from(data.is_none()));
        body.extend_from_slice(data.unwrap_or_default());
        self.out.send(Lane::Files, FILE_DATA, body);
    }

    /// The server answers a request of the remote machine.
    pub fn give(&self, request: u32, data: Option<Vec<u8>>) {
        let mut s = self.state.lock().unwrap();
        let Some((stream, wanted)) = s.wanted.remove(&request) else { return };
        let response = match data {
            Some(data) if data.len() <= wanted as usize => FileContentsResponse::new_data_response(stream, data),
            _ => FileContentsResponse::new_error(stream),
        };
        Self::post(&s, ClipboardMessage::SendFileContentsResponse(response));
    }
}

fn describe(file: &File) -> FileDescriptor {
    let mut d = FileDescriptor::new(file.name.clone());
    if let Some(size) = file.size {
        d = d.with_file_size(size);
    }
    if !file.path.is_empty() {
        d = d.with_relative_path(file.path.replace('/', "\\"));
    }
    d.with_attributes(if file.folder { ClipboardFileAttributes::DIRECTORY } else { ClipboardFileAttributes::NORMAL })
}

impl CliprdrBackend for Clipboard {
    fn max_message_size(&self) -> Option<usize> {
        // Text is UTF-16 on the wire; a list of files needs 592 bytes for each.
        Some((self.rules.max_text * 2 + 1024).max(8 * 1024 * 1024))
    }

    fn temporary_directory(&self) -> &str {
        ""
    }

    fn client_capabilities(&self) -> ClipboardGeneralCapabilityFlags {
        let mut flags = ClipboardGeneralCapabilityFlags::USE_LONG_FORMAT_NAMES;
        if self.rules.send_files || self.rules.receive_files {
            flags |= ClipboardGeneralCapabilityFlags::STREAM_FILECLIP_ENABLED
                | ClipboardGeneralCapabilityFlags::FILECLIP_NO_FILE_PATHS
                | ClipboardGeneralCapabilityFlags::CAN_LOCK_CLIPDATA
                | ClipboardGeneralCapabilityFlags::HUGE_FILE_SUPPORT_ENABLED;
        }
        flags
    }

    fn on_ready(&mut self) {
        let mut s = self.state.lock().unwrap();
        s.ready = true;
        Self::announce(&s);
    }

    fn on_request_format_list(&mut self) {
        let mut s = self.state.lock().unwrap();
        s.ready = true;
        Self::announce(&s);
    }

    fn on_process_negotiated_capabilities(&mut self, _: ClipboardGeneralCapabilityFlags) {}

    fn on_remote_copy(&mut self, formats: &[ClipboardFormat]) {
        let mut s = self.state.lock().unwrap();
        // What the browser offered is no longer on the remote clipboard.
        s.text = None;
        s.offer = None;
        if !s.files.is_empty() {
            s.files.clear();
            s.list += 1;
            self.out.json(CLIP_FILES, &FileList { id: s.list, files: &[] });
        }
        let has = |id| formats.iter().any(|f| f.id() == id);
        let list =
            formats.iter().find(|f| f.name().is_some_and(|n| n.value() == ClipboardFormatName::FILE_LIST.value()));
        // One request at a time: an answer does not say what it is for.
        if let Some(list) = list.filter(|_| self.rules.receive_files) {
            Self::post(&s, ClipboardMessage::SendInitiatePaste(list.id()));
        } else if self.rules.receive_text && has(ClipboardFormatId::CF_UNICODETEXT) {
            Self::post(&s, ClipboardMessage::SendInitiatePaste(ClipboardFormatId::CF_UNICODETEXT));
        }
    }

    fn on_format_data_request(&mut self, request: FormatDataRequest) {
        let s = self.state.lock().unwrap();
        let response = match &s.text {
            Some(text) if request.format == ClipboardFormatId::CF_UNICODETEXT => {
                // Windows programs expect both characters at the end of a line.
                let text = text.replace("\r\n", "\n").replace('\n', "\r\n");
                OwnedFormatDataResponse::new_unicode_string(&text)
            }
            _ => OwnedFormatDataResponse::new_error(),
        };
        Self::post(&s, ClipboardMessage::SendFormatData(response));
    }

    fn on_format_data_response(&mut self, response: FormatDataResponse<'_>) {
        if response.is_error() || !self.rules.receive_text {
            return;
        }
        if let Ok(text) = response.to_unicode_string() {
            let text = text.trim_end_matches('\0').replace("\r\n", "\n");
            if text.len() <= self.rules.max_text {
                self.out.send(Lane::Control, CLIP_TEXT, text.into_bytes());
            }
        }
    }

    fn on_file_contents_request(&mut self, request: FileContentsRequest) {
        let mut s = self.state.lock().unwrap();
        let file = s.offer.as_ref().and_then(|o| {
            o.files.iter().find(|f| i64::from(f.index) == i64::from(request.index) && !f.folder).map(|f| (o.id, f.size))
        });
        let refuse = FileContentsResponse::new_error(request.stream_id);
        let response = match file {
            Some((_, Some(size))) if request.flags.contains(FileContentsFlags::SIZE) => {
                FileContentsResponse::new_size_response(request.stream_id, size)
            }
            Some((offer, _)) if request.flags.contains(FileContentsFlags::RANGE) && s.wanted.len() < MAX_WAITING => {
                let len = request.requested_size.min(MAX_PIECE);
                s.next = s.next.wrapping_add(1);
                let id = s.next;
                s.wanted.insert(id, (request.stream_id, len));
                let mut body = Vec::with_capacity(24);
                for v in [id, offer, request.index as u32] {
                    body.extend_from_slice(&v.to_le_bytes());
                }
                body.extend_from_slice(&request.position.to_le_bytes());
                body.extend_from_slice(&len.to_le_bytes());
                self.out.send(Lane::Control, FILE_WANT, body);
                return;
            }
            _ => refuse,
        };
        Self::post(&s, ClipboardMessage::SendFileContentsResponse(response));
    }

    fn on_file_contents_response(&mut self, response: FileContentsResponse<'_>) {
        self.answer(response.stream_id(), (!response.is_error()).then(|| response.data()));
    }

    fn on_lock(&mut self, _: LockDataId) {}
    fn on_unlock(&mut self, _: LockDataId) {}

    fn on_remote_file_list(&mut self, files: &[FileDescriptor], lock: Option<u32>) {
        if !self.rules.receive_files {
            return;
        }
        let mut s = self.state.lock().unwrap();
        s.list += 1;
        s.lock = lock;
        s.files = files
            .iter()
            .enumerate()
            .map(|(i, f)| File {
                index: i as u32,
                name: f.name.clone(),
                path: f.relative_path.clone().unwrap_or_default().replace('\\', "/"),
                size: f.file_size,
                folder: f.attributes.is_some_and(|a| a.contains(ClipboardFileAttributes::DIRECTORY)),
            })
            .collect();
        self.out.json(CLIP_FILES, &FileList { id: s.list, files: &s.files });
    }
}

impl CliprdrBackendFactory for Clipboard {
    fn build_cliprdr_backend(&self) -> Box<dyn CliprdrBackend> {
        Box::new(self.clone())
    }
}
