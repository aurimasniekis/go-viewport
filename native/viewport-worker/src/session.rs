//! One RDP connection: how it is configured, what it reports, how it ends.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use ironrdp_cfg::{AudioMode, PropertySetExt as _};
use ironrdp_client::config::{ClipboardType, Config, ConfigBuilder, Destination, TransportKind};
use ironrdp_client::h264::H264DecoderFactory;
use ironrdp_client::rdp::{RdpClient, RdpInputEvent, RdpInputSender, RdpOutputEvent};
use ironrdp_connector::{ConnectorError, ConnectorErrorKind};
use ironrdp_input::{Database, MouseButton, MousePosition, Operation, Scancode, WheelRotations};
use ironrdp_pdu::rdp::capability_sets::InputFlags;
use ironrdp_pdu::rdp::client_info::PerformanceFlags;
use ironrdp_pdu::rdp::server_error_info::{ErrorInfo, ProtocolIndependentCode};
use ironrdp_propertyset::PropertySet;
use ironrdp_session::GracefulDisconnectReason;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::audio::Sound;
use crate::clipboard::{Clipboard, Rules};
use crate::pipeline::{Graphics, Pipeline};
use crate::proto::{self, Cursor, Lane, Out};
use crate::sandbox;
use crate::screen::{Quality, Screen};

/// The first message. It is the only one that holds a password.
#[derive(Deserialize)]
pub struct Start {
    /// The name the certificate and the logon are checked against.
    pub host: String,
    pub port: u16,
    /// The address the server resolved and approved. Nothing else is connected.
    pub address: String,
    pub username: String,
    #[serde(default)]
    pub domain: String,
    pub password: Zeroizing<String>,
    pub width: u16,
    pub height: u16,
    #[serde(default)]
    pub scale: u32,
    /// Refuse a server that offers no network level authentication.
    #[serde(default = "yes")]
    pub require_nla: bool,
    /// SHA-256 of the certificates that are trusted for this address.
    #[serde(default)]
    pub pins: Vec<String>,
    /// Only the pins count, whatever an authority signed.
    #[serde(default)]
    pub pins_only: bool,
    #[serde(default)]
    pub keyboard_layout: u32,
    #[serde(default)]
    pub client_name: String,
    #[serde(default)]
    pub admin_session: bool,
    #[serde(default)]
    pub alternate_shell: String,
    #[serde(default)]
    pub work_dir: String,
    #[serde(default)]
    pub load_balance_info: String,
    /// `local`, `remote` or `off`.
    #[serde(default)]
    pub audio: String,
    #[serde(default)]
    pub low_bandwidth: bool,
    #[serde(default)]
    pub experience: Experience,
    #[serde(default)]
    pub clipboard: Rules,
    #[serde(default)]
    pub quality: Quality,
    #[serde(default)]
    pub timeout_seconds: u64,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Experience {
    pub wallpaper: bool,
    pub themes: bool,
    pub animations: bool,
    pub window_drag: bool,
    pub font_smoothing: bool,
    pub composition: bool,
}

#[derive(Serialize)]
struct State<'a> {
    state: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'a str>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Certificate {
    pub sha256: String,
    pub der: String,
    pub problem: String,
}

/// Why a session ended, in a form the interface can explain.
#[derive(Serialize, Clone, Debug)]
pub struct Failure {
    pub class: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub certificate: Option<Certificate>,
}

impl Failure {
    pub fn new(class: &'static str, message: impl Into<String>) -> Self {
        Self { class, message: message.into(), certificate: None }
    }
}

pub fn state(out: &Out, state: &str, reason: Option<&str>) {
    out.json(proto::STATE, &State { state, reason });
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// What the callbacks of the connection leave behind for the final report.
#[derive(Default)]
struct Notes {
    certificate: Mutex<Option<Certificate>>,
    server_error: Mutex<Option<ErrorInfo>>,
    network_closed: AtomicBool,
    logon_error: Mutex<Option<String>>,
}

fn configure(
    start: &Start,
    notes: &Arc<Notes>,
    graphics: &Arc<Mutex<Graphics>>,
    sound: &Sound,
) -> anyhow::Result<Config> {
    let client_name = if start.client_name.is_empty() { "viewport" } else { &start.client_name };
    let mut performance = PerformanceFlags::empty();
    let e = &start.experience;
    for (wanted, flag) in [
        (e.wallpaper, PerformanceFlags::DISABLE_WALLPAPER),
        (e.themes, PerformanceFlags::DISABLE_THEMING),
        (e.animations, PerformanceFlags::DISABLE_MENUANIMATIONS),
        (e.window_drag, PerformanceFlags::DISABLE_FULLWINDOWDRAG),
    ] {
        if !wanted {
            performance |= flag;
        }
    }
    if e.font_smoothing {
        performance |= PerformanceFlags::ENABLE_FONT_SMOOTHING;
    }
    if e.composition {
        performance |= PerformanceFlags::ENABLE_DESKTOP_COMPOSITION;
    }

    let pins: Vec<String> = start.pins.iter().map(|p| p.to_ascii_lowercase().replace(':', "")).collect();
    let judge = {
        let notes = Arc::clone(notes);
        Arc::new(move |der: &[u8], _: &str, problem: &str| {
            let sha256 = hex(&Sha256::digest(der));
            if pins.contains(&sha256) {
                return true;
            }
            *notes.certificate.lock().unwrap() =
                Some(Certificate { sha256, der: hex(der), problem: problem.to_owned() });
            false
        })
    };
    // Called after TLS and before the logon, on every connection.
    let close = {
        let notes = Arc::clone(notes);
        Arc::new(move |_: &[u8]| match sandbox::close_network() {
            Ok(()) => {
                notes.network_closed.store(true, Ordering::Release);
                true
            }
            Err(error) => {
                tracing::error!(%error, "cannot close the network");
                false
            }
        })
    };

    let mut b = ConfigBuilder::new()
        .with_destination(Destination::from_parts(start.host.clone(), start.port))
        .with_initial_tcp_destination(Destination::from_parts(start.address.clone(), start.port))
        .with_transport(TransportKind::Direct)
        .with_username(start.username.clone())
        .with_password(start.password.as_str())
        .with_autologon(true)
        .with_credssp(true)
        .with_tls(!start.require_nla)
        .with_certificate_validation(ironrdp_tls::CertificateValidation::Strict)
        .with_certificate_validation_callback(judge)
        .with_server_public_key_callback(close)
        .with_desktop_width(start.width)
        .with_desktop_height(start.height)
        .with_keyboard_layout(start.keyboard_layout)
        .with_client_build(1)
        .with_client_dir("viewport")
        .with_client_name(client_name)
        .with_platform(ironrdp_pdu::rdp::capability_sets::MajorPlatformType::UNSPECIFIED)
        .with_performance_flags(performance)
        .with_server_pointer(true)
        .with_pointer_software_rendering(false)
        .with_graphics_pipeline(true)
        .with_h264_decoder(H264DecoderFactory::platform_default())
        .with_dvc({
            // Takes the place of the channel of the same name.
            let graphics = Arc::clone(graphics);
            move |_| Some(Pipeline::new(Arc::clone(&graphics)))
        })
        .with_compression(false)
        .with_administrative_session(start.admin_session)
        .with_connection_timeout(Duration::from_secs(start.timeout_seconds.clamp(1, 120)))
        .with_tcp_connect_attempt_timeout(Duration::from_secs(start.timeout_seconds.clamp(1, 30)))
        .with_clipboard(if start.clipboard.any() { ClipboardType::Enable } else { ClipboardType::Disable });
    if !start.domain.is_empty() {
        b = b.with_domain(start.domain.clone());
    }
    if start.scale >= 100 {
        b = b.with_desktop_scale_factor(start.scale.min(500));
    }
    if !start.alternate_shell.is_empty() {
        b = b.with_alternate_shell(start.alternate_shell.clone());
    }
    if !start.work_dir.is_empty() {
        b = b.with_work_dir(start.work_dir.clone());
    }
    if !start.load_balance_info.is_empty() {
        b = b.with_load_balance_info(start.load_balance_info.clone());
    }
    let mode = match start.audio.as_str() {
        "local" => {
            b = sound.attach(b, client_name.to_owned());
            AudioMode::RedirectToClient
        }
        "remote" => AudioMode::PlayOnServer,
        _ => AudioMode::Disabled,
    };
    // The setter for this needs the feature that plays sound on this machine.
    let mut properties = PropertySet::new();
    properties.set_audio_mode(mode);
    b.with_property_set(&properties)?.build()
}

/// The way from the messages of the server to the connection.
pub struct Handle {
    input: RdpInputSender,
    keys: Mutex<Database>,
    pub screen: Arc<Screen>,
    pub graphics: Arc<Mutex<Graphics>>,
    pub clipboard: Clipboard,
    /// Only when sound is played in the browser.
    pub sound: Option<Sound>,
}

impl Handle {
    pub fn close(&self) {
        self.input.request_graceful_close();
    }

    pub fn resize(&self, width: u16, height: u16, scale: u32) {
        let _ = self.input.try_send(RdpInputEvent::Resize {
            width,
            height,
            scale_factor: scale.clamp(100, 500),
            physical_size: None,
        });
    }

    /// Applies a batch of input. An unknown event ends the batch: its length is unknown too.
    pub fn input(&self, payload: &[u8]) {
        let mut c = Cursor(payload);
        let mut keys = self.keys.lock().unwrap();
        while !c.0.is_empty() {
            // Room is reserved first. A key that counts as pressed here but
            // never reached the machine would stay stuck.
            let Ok(permit) = self.input.try_reserve() else { return };
            let Some(events) = one_event(&mut c, &mut keys) else { return };
            if !events.is_empty() {
                permit.send(RdpInputEvent::FastPath(events));
            }
        }
    }
}

type Events = smallvec::SmallVec<[ironrdp_pdu::input::fast_path::FastPathInputEvent; 2]>;

fn one_event(c: &mut Cursor<'_>, keys: &mut Database) -> Option<Events> {
    let at = |x, y| Operation::MouseMove(MousePosition { x, y });
    Some(match c.u8()? {
        1 => {
            let (x, y) = (c.u16()?, c.u16()?);
            keys.apply([at(x, y)])
        }
        2 => {
            let (button, down, x, y) = (c.u8()?, c.u8()?, c.u16()?, c.u16()?);
            let button = MouseButton::from_web_button(button)?;
            let press =
                if down != 0 { Operation::MouseButtonPressed(button) } else { Operation::MouseButtonReleased(button) };
            keys.apply([at(x, y), press])
        }
        3 => {
            let (vertical, units) = (c.u8()?, c.u16()? as i16);
            keys.apply([Operation::WheelRotations(WheelRotations {
                is_vertical: vertical != 0,
                rotation_units: units,
            })])
        }
        4 => {
            let (down, extended, code) = (c.u8()?, c.u8()?, c.u8()?);
            let code = Scancode::from_u8(extended != 0, code);
            keys.apply([if down != 0 { Operation::KeyPressed(code) } else { Operation::KeyReleased(code) }])
        }
        5 => {
            let (down, character) = (c.u8()?, char::from_u32(c.u32()?)?);
            keys.apply([if down != 0 {
                Operation::UnicodeKeyPressed(character)
            } else {
                Operation::UnicodeKeyReleased(character)
            }])
        }
        6 => {
            let locks = c.u8()?;
            let on = |bit: u8| locks & bit != 0;
            std::iter::once(ironrdp_input::synchronize_event(on(1), on(2), on(4), on(8))).collect()
        }
        7 => keys.release_all(),
        _ => return None,
    })
}

/// Prepares the connection. `run` on the result drives it to its end.
pub fn prepare(start: &Start, out: &Out) -> anyhow::Result<(Handle, Session)> {
    let notes = Arc::new(Notes::default());
    let screen = Screen::new(start.quality.clone());
    let sender = Arc::new(OnceLock::new());
    let graphics = Graphics::new(Arc::clone(&screen), out.clone(), Arc::clone(&sender), start.quality.video);
    let graphics = Arc::new(Mutex::new(graphics));
    let sound = Sound::new(out.clone(), start.low_bandwidth);
    let config = configure(start, &notes, &graphics, &sound)?;
    let sound = (start.audio == "local").then_some(sound);
    let (events, receiver) = ironrdp_client::output_channel::output_channel(256);
    let clipboard = Clipboard::new(start.clipboard.clone(), out.clone());
    let mut client = RdpClient::new(config, events).with_desktop_updates().with_server_error_info_handler({
        let notes = Arc::clone(&notes);
        Box::new(move |info| *notes.server_error.lock().unwrap() = Some(info))
    });
    if start.clipboard.any() {
        client = client.with_cliprdr_backend_factory(Box::new(clipboard.clone()));
    }
    let input = client.input_sender();
    let _ = sender.set(input.clone());
    clipboard.connect(input.clone());
    let keys = Mutex::new(Database::new());
    let handle = Handle { input, keys, screen: Arc::clone(&screen), graphics, clipboard, sound };
    Ok((handle, Session { client, receiver, notes, screen, out: out.clone() }))
}

pub struct Session {
    client: RdpClient,
    receiver: ironrdp_client::output_channel::OutputEventReceiver,
    notes: Arc<Notes>,
    screen: Arc<Screen>,
    out: Out,
}

impl Session {
    /// Runs the connection. `Ok` is an end somebody asked for, with its reason.
    pub async fn run(self) -> Result<&'static str, Failure> {
        let Self { client, receiver, notes, screen, out } = self;
        state(&out, "connecting", None);
        let input = client.input_sender();
        // Decoding stays on this thread, and copying into the framebuffer moves
        // to another one.
        let mut events = tokio::spawn(follow(receiver, input, notes, screen, out));
        let lost = |_| Err(Failure::new("worker", "The connection ended unexpectedly."));
        tokio::select! {
            end = &mut events => end.unwrap_or_else(lost),
            () = Box::pin(client.run()) => events.await.unwrap_or_else(lost),
        }
    }
}

/// Handles what the connection reports until it ends.
async fn follow(
    mut receiver: ironrdp_client::output_channel::OutputEventReceiver,
    input: RdpInputSender,
    notes: Arc<Notes>,
    screen: Arc<Screen>,
    out: Out,
) -> Result<&'static str, Failure> {
    let mut end = Err(Failure::new("worker", "The connection ended without a reason."));
    while let Some(event) = receiver.recv().await {
        match event {
            RdpOutputEvent::DesktopUpdate(update) => {
                let (buffer, width, height, r) = update.into_parts();
                let size = (usize::from(r.right - r.left) + 1, usize::from(r.bottom - r.top) + 1);
                let extent = (usize::from(width.get()), usize::from(height.get()));
                screen.update(extent, r.left.into(), r.top.into(), size, &buffer);
            }
            RdpOutputEvent::Image { buffer, width, height } => {
                let extent = (usize::from(width.get()), usize::from(height.get()));
                screen.update(extent, 0, 0, extent, &buffer);
            }
            RdpOutputEvent::ServerInputFlags(flags) if !flags.contains(InputFlags::UNICODE) => {
                state(&out, "keys_only", None);
            }
            RdpOutputEvent::Connected => state(&out, "connected", None),
            RdpOutputEvent::LoginComplete => state(&out, "logged_on", None),
            RdpOutputEvent::PointerDefault => out.send(Lane::Control, proto::CURSOR, vec![0]),
            RdpOutputEvent::PointerHidden => out.send(Lane::Control, proto::CURSOR, vec![1]),
            RdpOutputEvent::PointerPosition { x, y } => {
                let mut body = vec![3];
                body.extend_from_slice(&x.to_le_bytes());
                body.extend_from_slice(&y.to_le_bytes());
                out.send(Lane::Control, proto::CURSOR, body);
            }
            RdpOutputEvent::PointerBitmap(p) => {
                let mut body = Vec::with_capacity(9 + p.bitmap_data.len());
                body.push(2);
                for v in [p.hotspot_x, p.hotspot_y, p.width, p.height] {
                    body.extend_from_slice(&v.to_le_bytes());
                }
                body.extend_from_slice(&p.bitmap_data);
                out.send(Lane::Control, proto::CURSOR, body);
            }
            RdpOutputEvent::DisplayResizeFallback(reason) => {
                // The next connection would reach out again, which this
                // process no longer can. The server starts a new one.
                state(&out, "resize_unsupported", Some(&format!("{reason:?}")));
                end = Ok("resize");
                input.request_close();
                break;
            }
            RdpOutputEvent::KeyboardIndicators(k) => {
                out.send(Lane::Control, proto::LOCKS, vec![k.bits() as u8]);
            }
            RdpOutputEvent::NetworkCharacteristics { average_rtt_ms, bandwidth_kbps, .. } => {
                out.json(proto::STATS, &serde_json::json!({"rdp_rtt_ms": average_rtt_ms, "rdp_kbps": bandwidth_kbps}));
            }
            RdpOutputEvent::ServerRedirected { .. } => {
                input.request_close();
                end = Err(redirected());
                break;
            }
            RdpOutputEvent::LogonError(info) => {
                let text = format!("{:?}", info.error_type);
                tracing::warn!(error = %text, "logon message");
                if !text.contains("SessionContinue") {
                    *notes.logon_error.lock().unwrap() = Some(text);
                }
            }
            RdpOutputEvent::ConnectionFailure(error) => {
                end = Err(explain_connect(&error, &notes));
                break;
            }
            RdpOutputEvent::Terminated(result) => {
                end = match result {
                    Ok(GracefulDisconnectReason::UserInitiated) => Ok("user"),
                    Ok(reason) => explain_end(&notes, &format!("{reason:?}")),
                    Err(error) => match explain_end(&notes, "") {
                        Err(known) if known.class != "disconnected" => Err(known),
                        _ => Err(Failure::new("transport", chain(&error))),
                    },
                };
                break;
            }
            _ => {}
        }
    }
    end
}

fn redirected() -> Failure {
    Failure::new(
        "redirected",
        "The server sent the connection on to another machine. ViewPort connects only to the machine that was approved.",
    )
}

fn chain(error: &(dyn std::error::Error + 'static)) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(e) = source {
        let next = e.to_string();
        if !text.contains(&next) {
            text.push_str(": ");
            text.push_str(&next);
        }
        source = e.source();
    }
    text
}

fn io_kind(error: &(dyn std::error::Error + 'static)) -> Option<std::io::ErrorKind> {
    let mut at = Some(error);
    while let Some(e) = at {
        if let Some(io) = e.downcast_ref::<std::io::Error>() {
            return Some(io.kind());
        }
        at = e.source();
    }
    None
}

fn explain_connect(error: &ConnectorError, notes: &Notes) -> Failure {
    use std::io::ErrorKind as K;
    if let Some(certificate) = notes.certificate.lock().unwrap().take() {
        let mut f = Failure::new("certificate", format!("The certificate is not trusted: {}", certificate.problem));
        f.certificate = Some(certificate);
        return f;
    }
    let text = chain(error);
    let lower = text.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| lower.contains(w));
    let class = match error.kind() {
        ConnectorErrorKind::AccessDenied => "authentication",
        ConnectorErrorKind::Credssp(_) => {
            if has(&["expired", "must change", "disabled", "locked", "restriction", "logon hours", "not been granted"])
            {
                "account"
            } else {
                "authentication"
            }
        }
        ConnectorErrorKind::Negotiation(_) => "negotiation",
        _ if has(&["hybrid", "credssp"]) && has(&["not", "required", "selected"]) => "negotiation",
        _ => match io_kind(error) {
            Some(K::ConnectionRefused) => "refused",
            Some(K::HostUnreachable | K::NetworkUnreachable) => "unreachable",
            Some(K::TimedOut) => "timeout",
            _ if has(&["timed out", "timeout"]) => "timeout",
            _ if has(&["refused"]) => "refused",
            _ if has(&["unreachable", "no route"]) => "unreachable",
            Some(K::PermissionDenied) if notes.network_closed.load(Ordering::Acquire) => return redirected(),
            Some(K::ConnectionReset | K::UnexpectedEof | K::BrokenPipe) => "closed",
            _ if has(&["certificate", "tls"]) => "tls",
            _ => "protocol",
        },
    };
    Failure::new(class, text)
}

/// The end of a session that stood, from the code the server gave.
fn explain_end(notes: &Notes, reason: &str) -> Result<&'static str, Failure> {
    use ProtocolIndependentCode as C;
    let info = notes.server_error.lock().unwrap().take();
    match info {
        Some(ErrorInfo::ProtocolIndependentCode(code)) => match code {
            C::None => Ok("remote"),
            C::LogoffByUser => Ok("signed_out"),
            C::RpcInitiatedLogoff => Ok("signed_out"),
            C::RpcInitiatedDisconnect | C::RpcInitiatedDisconnectByuser => Ok("remote"),
            C::DisconnectedByOtherconnection => {
                Err(Failure::new("replaced", "Someone connected to the same session from another place."))
            }
            C::IdleTimeout => Err(Failure::new("remote_idle", code.description())),
            C::LogonTimeout => Err(Failure::new("remote_limit", code.description())),
            C::ServerDeniedConnection | C::ServerInsufficientPrivileges | C::ServerFreshCredentialsRequired => {
                Err(Failure::new("account", code.description()))
            }
            _ => Err(Failure::new("remote_error", code.description())),
        },
        Some(other) => Err(Failure::new("remote_error", format!("{other:?}"))),
        None => match notes.logon_error.lock().unwrap().take() {
            Some(error) => Err(Failure::new("authentication", error)),
            None if reason.is_empty() => Err(Failure::new("disconnected", "")),
            None => Ok("remote"),
        },
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// The configuration of a session with this choice for sound.
    pub fn config(audio: &str) -> (Config, Sound) {
        let start: Start = serde_json::from_value(serde_json::json!({
            "host": "machine.example", "port": 3389, "address": "192.0.2.1", "username": "alice",
            "password": "secret", "width": 800, "height": 600, "audio": audio,
        }))
        .unwrap();
        let out = Out::held();
        let screen = Screen::new(Quality::default());
        let graphics = Graphics::new(screen, out.clone(), Arc::default(), false);
        let sound = Sound::new(out, false);
        let config = configure(&start, &Arc::default(), &Arc::new(Mutex::new(graphics)), &sound).unwrap();
        (config, sound)
    }
}
