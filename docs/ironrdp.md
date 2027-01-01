# IronRDP

[IronRDP](https://github.com/Devolutions/IronRDP) is an implementation of RDP in
Rust, licensed under Apache-2.0 or MIT. ViewPort uses it for everything between
the worker and the remote machine.

**Version:** commit `c97ed26535d3`, `ironrdp-client` 0.3.0, pinned in
`native/viewport-worker/Cargo.toml` and `Cargo.lock`. It is a commit and not a
release because the client library with its events, clipboard and graphics
pipeline is not on crates.io in the form used here. `viewport-worker --version`,
the health page and the metric `viewport_worker_info` name it.

## Its parts

| Crate | Used for |
| ----- | -------- |
| `ironrdp-client` | the connection, the session loop, reconnecting for a new size |
| `ironrdp-connector`, `ironrdp-tls` | the logon with TLS and CredSSP |
| `ironrdp-session` | decoding, the graphics pipeline |
| `ironrdp-cliprdr` | clipboard and files |
| `ironrdp-rdpsnd` | sound |
| `ironrdp-rdpdr` | the channel for devices, empty: Windows sends no sound without it |
| `ironrdp-input` | keyboard and mouse |
| `ironrdp-web`, `iron-remote-desktop` | **not used**: the client in WebAssembly |
| `ironrdp-rdcleanpath` | **not used**: see below |

## RDCleanPath and the browser client

The browser client runs IronRDP as WebAssembly. A browser cannot open a TCP
connection, so a proxy does, and RDCleanPath is what the two agree on: the
browser sends the machine's address, a token and the first RDP message; the
proxy connects, does the TLS handshake and answers with the certificates of the
server; after that it copies bytes.

ViewPort does not use it. The proxy cannot see or restrict what the RDP
connection carries, and CredSSP runs in the browser and needs the password
there. [Decision 1](adr/0001-native-worker.md) compares the two.

## What the worker adds

- Changed parts of the desktop, encoded only when the browser is ready for them.
- Certificates: the system's authorities, or fingerprints trusted in ViewPort.
  The decision is made before the password is sent.
- A name for every kind of failure.
- Clipboard text with a limit, and files in pieces.
- Isolation, see [Security](security.md).

- H.264 passed on to the browser. For that `src/pipeline.rs` stands in front of
  IronRDP's graphics pipeline. IronRDP looks its pipeline up by type, so one line of
  `ironrdp-dvc` is changed, in `vendor/`. The README there says which.

## Known limits of this version

| What | Effect |
| ---- | ------ |
| Bulk compression is off | IronRDP does not unpack compressed control messages while the size changes, so a live change of size failed with it. More bytes between the worker and the machine. |
| A server that changes its size during the deactivation sequence of FreeRDP's shadow server | IronRDP fails with `read deactivation-reactivation sequence step … invalid pdu_type`. Use a fixed size for such a server. |
| The connection reports no steps | "Negotiating" and "signing in" are shown as one state, connecting. |

## Left out on purpose

IronRDP can do much more than ViewPort asks of it: devices, gateways, UDP,
RemoteApp and others. Only what ViewPort uses is compiled in.

- **Redirection to another machine** is refused. A broker names the new address,
  and nobody has checked that address. The session ends with a message.
- **Remote Desktop Gateway** is not offered. Machines have to be reachable from
  the server.
- **Drives, printers, USB, cameras, smart cards** would need a counterpart in the
  browser, which mostly does not exist.

## A new version

1. Change `rev` of every IronRDP crate in `Cargo.toml`, then `cargo update`.
2. `make worker worker-check`.
3. `make web build test-rdp`, which runs real sessions.
4. Connect to a Windows machine: no test here does that.
5. Update the version on this page and look through [the capabilities](ironrdp-capabilities.md).
