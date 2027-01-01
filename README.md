<p align="center">
  <img src="docs/public/logo.svg" alt="" width="72" height="72">
</p>

<h1 align="center">ViewPort</h1>

<p align="center">
  <strong>Remote desktops in the browser.</strong><br>
  RDP from your own server, on every screen. Nothing to install on the way.
</p>

<p align="center">
  <a href="https://github.com/aurimasniekis/go-viewport/actions/workflows/ci.yml"><img src="https://github.com/aurimasniekis/go-viewport/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/aurimasniekis/go-viewport/releases"><img src="https://img.shields.io/github/v/release/aurimasniekis/go-viewport?include_prereleases" alt="Release"></a>
  <a href="https://hub.docker.com/r/aurimasniekis/viewport"><img src="https://img.shields.io/docker/v/aurimasniekis/viewport?label=docker&sort=semver" alt="Docker image"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/aurimasniekis/go-viewport" alt="License: Apache-2.0"></a>
  <a href="https://aurimasniekis.github.io/go-viewport/"><img src="https://img.shields.io/badge/docs-aurimasniekis.github.io-blue" alt="Documentation"></a>
</p>

<p align="center">
  <a href="https://aurimasniekis.github.io/go-viewport/">Documentation</a> ·
  <a href="#try-it">Try it</a> ·
  <a href="https://aurimasniekis.github.io/go-viewport/tour">Tour</a> ·
  <a href="docs/installation.md">Install</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/public/screenshots/desktop-dark.png"><img src="docs/public/screenshots/desktop-light.png" alt="A remote desktop in the browser with files, a text and a terminal, and the toolbar above it" width="860"></picture>
</p>

## Features

- **Feels close.** The desktop follows your window and text stays sharp. H.264 of the machine goes to the browser as it is, so a small server is enough.
- **Survives a bad line.** Reload, change the network, come back: the desktop is still there. A slow line gets fewer pictures instead of old ones.
- **On phones too.** A touchpad for your finger, pinch to zoom, and a bar with the keys a phone lacks.
- **Clipboard, files and sound.** Text and files go both ways. Turn off what should not leave.
- **A library.** Folders, tags, favorites, profiles, and import of `.rdp` files.
- **Passwords stay inside.** People use a shared credential without seeing it. The browser never gets it.
- **Rules that hold.** Which machines may be reached, checked certificates, roles, two-factor sign-in, OpenID Connect and an audit log.
- **Connected.** API, MCP server, webhooks, Pulse, Prometheus, and Terraform through TerraLink.

One service, one data directory, one SQLite file. RDP is spoken by
[IronRDP](https://github.com/Devolutions/IronRDP), in a confined process for each
session.

## Screenshots

The real interface with the made-up data of `make demo`, and a small Linux desktop.
There are more in the [tour](https://aurimasniekis.github.io/go-viewport/tour).

| Library | Files |
| --- | --- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/public/screenshots/library-dark.png"><img src="docs/public/screenshots/library-light.png" alt="The library with favorite connections, tags and folders"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/public/screenshots/files-dark.png"><img src="docs/public/screenshots/files-light.png" alt="The files panel next to the desktop, with a place to drop files and the files copied there"></picture> |
| **Connect** | **Policy** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/public/screenshots/connect-dark.png"><img src="docs/public/screenshots/connect-light.png" alt="The page before a connection with user name, password and the choice to remember it"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/public/screenshots/policy-dark.png"><img src="docs/public/screenshots/policy-light.png" alt="The policy with the directions of clipboard and files, safety and the largest desktop"></picture> |

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/public/screenshots/phone-library-dark.png"><img src="docs/public/screenshots/phone-library-light.png" alt="The library on a phone with favorite connections" width="220"></picture>
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/public/screenshots/phone-desktop-dark.png"><img src="docs/public/screenshots/phone-desktop-light.png" alt="A remote desktop on a phone with the toolbar and the bar of extra keys" width="220"></picture>
</p>

## Try it

With Go 1.27, Rust 1.94, a C++ compiler, Node 24 and pnpm 11:

```sh
make demo
```

This starts it on <http://localhost:8198> with made-up accounts and connections, and
prints how to sign in. Everything is gone when you stop it.

## Run it

```sh
docker run -d --name viewport -p 127.0.0.1:8090:8090 -v viewport-data:/data \
  -e VIEWPORT_HTTP_EXTERNAL_URL=http://localhost:8090 aurimasniekis/viewport:0.1
```

Open <http://localhost:8090>. `docker logs viewport` has a one-time token for the
setup page. To reach it from other devices, put it behind
[HTTPS](docs/reverse-proxy.md): browsers want it for the clipboard, sound and H.264.
[Installation](docs/installation.md) has Compose, the archives for Linux and macOS,
and building from source.

Back up the data directory **with its master key**; without the key stored secrets
are lost. See [Backup and restore](docs/backup-restore.md).

## Documentation

| | |
| --- | --- |
| Start | [What is ViewPort?](docs/introduction.md), [Try it](docs/getting-started.md), [Compatibility](docs/browser-compatibility.md) |
| Use | [Connections](docs/connections.md), [Display](docs/display.md), [Quality](docs/quality.md), [Keyboard](docs/keyboard.md), [Touch](docs/touch.md), [Apps](docs/apps.md), [Clipboard](docs/clipboard.md), [Files](docs/file-transfer.md) |
| Operate | [Installation](docs/installation.md), [Configuration](docs/configuration.md), [Reverse proxy](docs/reverse-proxy.md), [Cloudflare Tunnel](docs/cloudflare-tunnel.md), [Troubleshooting](docs/troubleshooting.md) |
| Protect | [Security](docs/security.md), [Permissions](docs/authorization.md), [Credentials](docs/credentials.md), [Certificates](docs/certificates.md), [Network rules](docs/network-policies.md) |
| Connect | [MCP](docs/mcp.md), [Pulse](docs/pulse.md), [Terraform](docs/terralink.md) |
| Develop | [Development](docs/development.md), [Architecture](docs/architecture.md), [IronRDP](docs/ironrdp.md), [Testing](docs/testing.md), [Roadmap](docs/roadmap.md) |

## Develop

```sh
make dev      # http://127.0.0.1:5173, without data; sign in as admin / development-only
make docs-dev # the documentation site
make check    # lint, race tests, the worker, and types, lint and tests of the interface
make web worker build e2e   # a browser against the real binary
make test-rdp # real remote desktops, in containers
make gen      # after a change of the API
```

Licensed under the [Apache License 2.0](LICENSE). [NOTICE](NOTICE) names what is inside.
