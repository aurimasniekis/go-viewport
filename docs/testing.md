# Testing

| Command | What | Needs |
| ------- | ---- | ----- |
| `make check` | lint, Go tests with the race detector, the worker, types, lint and tests of the interface | Go, Rust, Node |
| `make web worker build e2e` | every page on a desktop and a phone, with accessibility | Chromium of Playwright |
| `make test-rdp` | real sessions with two RDP servers | Docker |
| `make test-proxy` | the container image, directly and behind three proxies, with a real desktop | Docker |
| `make measure` | delay, slow lines, encoding | Docker |

Pictures of every page and of sessions are in `web/test-results/pictures`.

## The RDP servers

They run in containers and listen on 127.0.0.1 only. Never publish them: their
password is in this repository.

- `test/xrdp`: xrdp 0.10.1 on Debian with a small desktop. TLS without network
  level authentication.
- `test/freerdp`: the shadow server of FreeRDP. Network level authentication.

The browser tests look inside the machine for what arrived, such as the text of a
file or the position of the pointer, since a picture alone proves little.

## What real sessions have shown

| | Chromium | Firefox | WebKit |
| - | -------- | ------- | ------ |
| Unknown certificate, trust, connect | ✓ | ✓ | ✓ |
| Keys, shortcuts, mouse, 900 characters without loss | ✓ | ✓ | ✓ |
| New size of the window | ✓ | ✓ | ✓ |
| Clipboard with Lithuanian, emoji, several lines | ✓ | ✓ | ✓ |
| Files both ways, compared by checksum | ✓ | ✓ | ✓ |
| Reload and return to the same desktop | ✓ | ✓ | ✓ |
| Sound | ✓ | ✓ | – |
| Line to the machine cut, line to the browser cut | ✓ | | |
| Taken over by a second window, signed out elsewhere | ✓ | | |
| Two desktops in one window | ✓ | | |
| A connection made view only while its session is open | ✓ | | |
| H.264 of FreeRDP passed on, reload, a decoder that breaks | Chrome | | |
| Network level authentication, wrong and right password | ✓ | | |
| Caddy, Nginx, Traefik, direct | ✓ | | |

H.264 with 4112 × 2658 was decoded and compared with ffmpeg, pixel by pixel. That is
the size macrdp sends with HiDPI.

H.264 that is passed on: twelve random sessions are compared with plain decoding,
pixel by pixel, in the tests of the worker. The server of the real sessions is
FreeRDP with x264. A small library makes it send AVC420, as macrdp does; by itself it
sends AVC444 to new clients. Playwright's Chromium has no H.264, so this test needs
Google Chrome.

One person used macrdp, without HiDPI, from Chrome on an iPhone through a quick tunnel
of Cloudflare. H.264 was passed on at 1290 × 2232 with 46 frames a second. That was a
short look and not a test of everything.

## What nobody has tested

- **Windows**, any version. This is the largest gap.
- Cloudflare Access, and a tunnel for longer than a few minutes.
- Safari, real phones and tablets beyond that look, real mobile networks.
- Linux on amd64 and macOS on Intel; the release builds them.
- Kerberos, connection brokers, H.264 of Windows.
- Many sessions at once, and sessions of many hours.
