//! What the process gives up, because it reads data from a machine nobody vouches for.

/// Runs first: no core dump may hold a password, and nobody may attach.
pub fn at_start() {
    // SAFETY: plain system calls with constant arguments.
    unsafe {
        let none = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
        libc::setrlimit(libc::RLIMIT_CORE, &none);
        let files = libc::rlimit { rlim_cur: 128, rlim_max: 128 };
        libc::setrlimit(libc::RLIMIT_NOFILE, &files);
        #[cfg(target_os = "linux")]
        {
            libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0);
            // The end of standard input ends the worker as well. This also
            // covers a server that was killed while the pipe stays open.
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL, 0, 0, 0);
        }
    }
}

/// Runs when the connection to the approved address stands, before the logon.
/// From then on the process opens no other connection and starts no program, so
/// a server cannot send it, and the credentials, to another machine.
#[cfg(target_os = "linux")]
pub fn close_network() -> Result<(), String> {
    const LOAD: u16 = 0x20; // BPF_LD | BPF_W | BPF_ABS
    const JUMP_EQ: u16 = 0x15; // BPF_JMP | BPF_JEQ | BPF_K
    const JUMP_GE: u16 = 0x35; // BPF_JMP | BPF_JGE | BPF_K
    const RETURN: u16 = 0x06; // BPF_RET | BPF_K
    const ALLOW: u32 = 0x7fff_0000;
    const REFUSE: u32 = 0x0005_0000 | libc::EACCES as u32;
    // Numbers of calls mean something else in another ABI of the same kernel:
    // whoever may use those walks around the list.
    #[cfg(target_arch = "x86_64")]
    const NATIVE: u32 = 0xc000_003e;
    #[cfg(target_arch = "aarch64")]
    const NATIVE: u32 = 0xc000_00b7;
    const X32: u32 = 0x4000_0000;

    let refused = [
        libc::SYS_socket,
        libc::SYS_connect,
        libc::SYS_bind,
        libc::SYS_listen,
        libc::SYS_io_uring_setup,
        libc::SYS_execve,
        libc::SYS_execveat,
        libc::SYS_ptrace,
    ];
    let step = |code, jt, jf, k| libc::sock_filter { code, jt, jf, k };
    let mut program = vec![
        step(LOAD, 0, 0, 4), // the ABI
        step(JUMP_EQ, 1, 0, NATIVE),
        step(RETURN, 0, 0, REFUSE),
        step(LOAD, 0, 0, 0), // the number of the call
        step(JUMP_GE, refused.len() as u8 + 1, 0, X32),
    ];
    for (i, call) in refused.iter().enumerate() {
        program.push(step(JUMP_EQ, (refused.len() - i) as u8, 0, *call as u32));
    }
    program.push(step(RETURN, 0, 0, ALLOW));
    program.push(step(RETURN, 0, 0, REFUSE));
    let filter = libc::sock_fprog { len: program.len() as u16, filter: program.as_mut_ptr() };

    // SAFETY: the filter outlives the call, which copies it.
    unsafe {
        if libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let rc = libc::syscall(
            libc::SYS_seccomp,
            libc::SECCOMP_SET_MODE_FILTER,
            libc::SECCOMP_FILTER_FLAG_TSYNC,
            &filter as *const libc::sock_fprog,
        );
        if rc != 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn close_network() -> Result<(), String> {
    use std::ffi::{CStr, c_char, c_int};
    unsafe extern "C" {
        fn sandbox_init(profile: *const c_char, flags: u64, error: *mut *mut c_char) -> c_int;
    }
    let profile = c"(version 1)(allow default)(deny network-outbound)(deny network-bind)(deny process-exec)";
    let mut error: *mut c_char = std::ptr::null_mut();
    // SAFETY: both strings are valid for the call.
    unsafe {
        if sandbox_init(profile.as_ptr(), 0, &mut error) == 0 {
            return Ok(());
        }
        Err(if error.is_null() {
            "sandbox_init failed".into()
        } else {
            CStr::from_ptr(error).to_string_lossy().into_owned()
        })
    }
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
mod tests {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};

    /// Runs in a process of its own: the filter cannot be taken back.
    #[test]
    fn keeps_the_open_connection_and_refuses_another() {
        if std::env::var_os("VIEWPORT_SANDBOX_CHILD").is_none() {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "sandbox::tests::keeps_the_open_connection_and_refuses_another"])
                .env("VIEWPORT_SANDBOX_CHILD", "1")
                .status()
                .unwrap();
            assert!(status.success());
            return;
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = listener.local_addr().unwrap();
        let mut open = TcpStream::connect(at).unwrap();
        let (mut peer, _) = listener.accept().unwrap();

        super::close_network().unwrap();

        open.write_all(b"x").unwrap();
        peer.read_exact(&mut [0u8]).unwrap();
        let other = std::thread::spawn(move || TcpStream::connect(at)).join().unwrap();
        assert!(other.is_err(), "a new connection must be refused");
    }
}
