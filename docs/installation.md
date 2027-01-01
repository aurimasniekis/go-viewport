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

Each open session is a process. What it takes depends on the size of the desktop and
on how the machine sends it. Measured while the whole desktop changed, and some
seconds after:

| Desktop | xrdp | H.264, decoded by ViewPort | H.264, passed on to the browser |
| ------- | ---- | -------------------------- | ------------------------------- |
| 1920 × 1080 | 109 MB, then 96 | 123 MB, then 114 | 49 MB, then 44 |
| 2880 × 1800 | 233 MB, then 200 to 231 | 251 MB, then 237 | 73 MB, then 69 |
| 3840 × 2160 | 334 MB, then 302 | 377 MB, then 355 | 100 MB, then 95 |

The H.264 came from FreeRDP. With made-up data in the size of a Mac with a dense
screen, 4112 × 2658, the graphics part alone took up to 497 MB, and 353 MB at rest.
Windows was not measured. Version 0.1.0 was seen with up to 980 MB in real use, the
server and one session together.

Plan for 250 MB for each desktop of 1920 × 1080 and 500 MB for each larger one up to
3840 × 2160, the largest size by default. The [settings for the display](display.md)
limit the size that ViewPort asks for. A machine that does not take that size and keeps
its own can be larger, and needs more memory. The log of the server says the size each
machine sends, as "desktop size". A raised limit needs more: about 700 MB for each
desktop of 4112 × 2658 and 1.5 GB for one of 7680 × 4320. These two are estimates:
the graphics part alone was measured at up to 497 MB and 1.3 GB, and the rest is room
for everything else. A session uses the processor only while something moves. See
[Performance](performance.md).
