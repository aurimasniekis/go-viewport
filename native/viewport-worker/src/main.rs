//! One RDP session of ViewPort.
//!
//! The server starts one of these for each session and talks to it over
//! standard input and output. It takes no arguments and no environment: the
//! first message says what to connect to. When standard input ends, so does it.

mod audio;
mod clipboard;
mod mask;
mod memory;
mod pipeline;
mod proto;
mod sandbox;
mod screen;
mod session;
mod sps;

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use proto::{Cursor, Out};
use session::{Failure, Handle, Start};

/// The IronRDP this was built with. `build.rs` reads it from Cargo.lock.
const IRONRDP: &str = env!("IRONRDP_VERSION");

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("viewport-worker {} protocol {} ironrdp {IRONRDP}", env!("CARGO_PKG_VERSION"), proto::PROTOCOL);
        return;
    }
    sandbox::at_start();
    memory::at_start();
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("VIEWPORT_WORKER_LOG")
                .unwrap_or_else(|_| "warn,viewport_worker::audio=info,viewport_worker::screen=info".into()),
        )
        .json()
        .init();

    let out = Out::start(std::io::stdout());
    out.json(
        proto::HELLO,
        &serde_json::json!({"protocol": proto::PROTOCOL, "version": env!("CARGO_PKG_VERSION"), "ironrdp": IRONRDP}),
    );
    let code = match run(&out) {
        Ok(reason) => {
            session::state(&out, "closed", Some(reason));
            0
        }
        Err(failure) => {
            out.json(proto::ERROR, &failure);
            1
        }
    };
    out.finish();
    // Other threads still wait for input. There is nothing left to tidy up.
    std::process::exit(code);
}

fn run(out: &Out) -> Result<&'static str, Failure> {
    let broken = |e: String| Failure::new("worker", e);
    let mut input = std::io::stdin().lock();
    let (kind, body) =
        proto::read(&mut input).map_err(|e| broken(e.to_string()))?.ok_or_else(|| broken("no start message".into()))?;
    drop(input);
    if kind != proto::START {
        return Err(broken("the first message must be the start".into()));
    }
    let body = zeroize::Zeroizing::new(body);
    let start: Start = serde_json::from_slice(&body).map_err(|e| broken(format!("start message: {e}")))?;
    drop(body);
    let trust = match start.pins_only {
        true => Some(trust_nobody().map_err(|e| broken(format!("trust store: {e}")))?),
        false => None,
    };

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|e| broken(e.to_string()))?;
    let (handle, session) =
        session::prepare(&start, out).map_err(|e| Failure::new("configuration", format!("{e:#}")))?;
    drop(start);
    let handle = Arc::new(handle);

    std::thread::spawn({
        let handle = Arc::clone(&handle);
        move || listen(&handle)
    });
    std::thread::spawn({
        let (screen, out) = (Arc::clone(&handle.screen), out.clone());
        move || screen.encode(&out)
    });
    runtime.spawn(report(Arc::clone(&handle), out.clone()));
    let end = runtime.block_on(session.run());
    handle.screen.close();
    if let Some(file) = trust {
        let _ = std::fs::remove_file(file);
    }
    end
}

/// Makes the platform trust one authority whose key no longer exists, so that
/// every certificate comes to the callback that compares the pins.
fn trust_nobody() -> std::io::Result<std::path::PathBuf> {
    let path = std::env::temp_dir().join(format!("viewport-worker-{}.pem", std::process::id()));
    std::fs::write(&path, include_str!("nobody.pem"))?;
    // SAFETY: no other thread runs yet that reads the environment.
    unsafe {
        std::env::set_var("SSL_CERT_FILE", &path);
        std::env::remove_var("SSL_CERT_DIR");
    }
    Ok(path)
}

fn listen(handle: &Handle) {
    let mut input = std::io::BufReader::with_capacity(64 * 1024, std::io::stdin());
    while let Ok(Some((kind, body))) = proto::read(&mut input) {
        if receive(handle, kind, body).is_none() {
            tracing::warn!(kind, "a message was too short or not understood");
        }
    }
    // The server is gone or closed the pipe on purpose.
    handle.close();
    std::thread::sleep(Duration::from_secs(2));
    std::process::exit(0);
}

fn receive(handle: &Handle, kind: u8, body: Vec<u8>) -> Option<()> {
    let mut c = Cursor(&body);
    match kind {
        proto::INPUT => handle.input(&body),
        proto::ACK => {
            handle.screen.acknowledge(c.u32()?);
            // A key must not wait for a picture that is being decoded.
            if handle.screen.held.load(Ordering::Acquire) {
                handle.graphics.lock().unwrap().answered();
            }
        }
        proto::RESIZE => handle.resize(c.u16()?, c.u16()?, c.u32()?),
        proto::QUALITY => {
            let quality: screen::Quality = serde_json::from_slice(&body).ok()?;
            handle.graphics.lock().unwrap().set_allowed(quality.video);
            handle.screen.set_quality(quality);
        }
        proto::VIEW => handle.graphics.lock().unwrap().set_visible(c.u8()? != 0),
        proto::DECODES => handle.graphics.lock().unwrap().set_decodes(c.u8()? != 0),
        proto::CLOSE => handle.close(),
        proto::SEND_TEXT => handle.clipboard.send_text(String::from_utf8(body).ok()?),
        proto::SEND_FILES => handle.clipboard.send_files(serde_json::from_slice(&body).ok()?),
        proto::FILE_READ => handle.clipboard.read(c.u32()?, c.u32()?, c.u32()?, c.u64()?, c.u32()?),
        proto::FILE_GIVE => {
            let (request, failed) = (c.u32()?, c.u8()? != 0);
            handle.clipboard.give(request, (!failed).then(|| c.0.to_vec()));
        }
        _ => return None,
    }
    Some(())
}

/// Numbers for the statistics of the interface, each second.
async fn report(handle: Arc<Handle>, out: Out) {
    let mut every = tokio::time::interval(Duration::from_secs(1));
    let mut before = screen::Counters::default();
    let mut keeper = memory::Keeper::default();
    let mut logged = (0, 0, false);
    loop {
        every.tick().await;
        let passing = {
            let mut graphics = handle.graphics.lock().unwrap();
            graphics.answered();
            graphics.passing()
        };
        let now = handle.screen.counters();
        keeper.look(&now);
        screen::log_size(&mut logged, &now);
        let frames = now.frames - before.frames;
        out.json(
            proto::STATS,
            &serde_json::json!({
                "fps": frames,
                "video": now.video - before.video,
                "passing": passing,
                "bytes": now.bytes - before.bytes,
                "encode_ms": if frames > 0 { (now.encode_us - before.encode_us) as f64 / 1000.0 / frames as f64 } else { 0.0 },
                "frame_ms": now.delay_ms,
                "base_ms": now.base_ms,
                "bytes_per_second": now.bytes_per_second,
                "saving": now.saving,
                "inflight": now.inflight,
                "sound": handle.sound.as_ref().map(audio::Sound::report),
            }),
        );
        before = now;
    }
}
