# Installation

ViewPort is one service with one data directory. It needs to reach the machines on
their RDP port, and browsers need to reach it over HTTPS.

## Container

Images for Linux on amd64 and arm64 are on Docker Hub (`aurimasniekis/viewport`) and
GitHub (`ghcr.io/aurimasniekis/viewport`). With the
[`compose.yaml`](https://github.com/aurimasniekis/go-viewport/blob/main/compose.yaml)
of the repository:

```sh
VIEWPORT_HTTP_EXTERNAL_URL=https://desktops.example.com docker compose up -d
```

Or without it:

```sh
docker run -d --name viewport -p 127.0.0.1:8090:8090 -v viewport-data:/data \
  -e VIEWPORT_HTTP_EXTERNAL_URL=https://desktops.example.com \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  aurimasniekis/viewport:0.1
```

`compose.yaml` runs it as an unprivileged user with a read-only file system and
without capabilities. This is how the tests run it too. Everything it keeps is in
the volume `/data`.

## Archive

The [releases](https://github.com/aurimasniekis/go-viewport/releases) have archives for
Linux and macOS, each on amd64 and arm64. An archive has two programs: `viewport`, the server, and `viewport-worker`, which
speaks RDP. Keep them next to each other.

```sh
./viewport serve
```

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
something moves. See [Performance](performance.md).
