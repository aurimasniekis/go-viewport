# Installation

ViewPort is one service with one data directory. It needs to reach the machines on
their RDP port, and browsers need to reach it over HTTPS.

## Container

```sh
docker build -t viewport .
VIEWPORT_HTTP_EXTERNAL_URL=https://desktops.example.com docker compose up -d
```

`compose.yaml` runs it as an unprivileged user with a read-only file system and
without capabilities. This is how the tests run it too. Everything it keeps is in
the volume `/data`.

## Archive

An archive has two programs: `viewport`, the server, and `viewport-worker`, which
speaks RDP. Keep them next to each other.

```sh
./viewport serve
```

| Platform | Built by the release | Tested |
| -------- | -------------------- | ------ |
| Linux arm64 | yes | yes, as a container |
| Linux amd64 | yes | no |
| macOS arm64 | yes | yes |
| macOS amd64 | yes | no |

The worker for Linux needs glibc 2.36 or later (Debian 12, Ubuntu 24.04, Fedora
37). Alpine is not supported.

## From source

Go 1.27, Rust 1.94, Node 24, pnpm 11 and a C++ compiler:

```sh
make web worker build
./bin/viewport serve
```

## The first account

While there is no account the log has a one-time token for the setup page. Or set
`VIEWPORT_BOOTSTRAP_PASSWORD` for the first start.

## Then

1. Put it behind [HTTPS](reverse-proxy.md).
2. Say which [machines may be reached](network-policies.md).
3. Keep the [master key](credentials.md#encryption) somewhere safe.
4. Add a [connection](connections.md).

## How large

Each open session is a process. In our tests one took 70 MB of memory with a
desktop of 1280 × 860, and one with a real machine was seen at 370 MB. Plan for
400 MB. It uses the processor only while
something moves. A server with many sessions was not measured. See
[Performance](performance.md).
