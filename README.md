# ViewPort

Remote desktops (RDP) in the browser, from your own server.

- **Library** of connections with folders, tags, favorites, profiles and import of `.rdp` files
- **Desktop** that follows the window, stays sharp, and comes back after a reload or a broken line
- **Phones**: touchpad mode, pinch to zoom, a bar with the missing keys
- **Clipboard, files and sound**, each of which can be turned off
- **Shared credentials** that people use without seeing them
- **Rules** for which machines may be reached, checked certificates, two-factor sign-in, OpenID Connect, audit log
- **For other systems**: API, MCP, webhooks, Pulse, Prometheus, Terraform

One service, one data directory, one SQLite file. RDP is spoken by
[IronRDP](https://github.com/Devolutions/IronRDP), in a confined process for each
session.

> **Status:** works with xrdp and FreeRDP servers in Chromium, Firefox and WebKit.
> Nobody has tested it with Windows yet. [What was tested](docs/testing.md).

## Try it

```sh
make demo
```

This starts it with made-up accounts and data on <http://localhost:8098> and
prints how to sign in. Everything is gone when you stop it.

## Run it

```sh
make web worker build
./bin/viewport serve
```

Open <http://127.0.0.1:8090>. While there is no account, the log has a one-time
token for the setup page. With Docker: `make docker`, then see `compose.yaml`.

Everything is configured with `viewport.yaml` or environment variables:
[docs/reference/environment.md](docs/reference/environment.md). Back up the data
directory **with its master key**; without the key stored secrets are lost.
`make backup` copies the database while the server runs.

## Develop

Go 1.27, Rust 1.94 with a C++ compiler, Node 24 and pnpm 11.

```sh
make dev      # http://127.0.0.1:5173, without data; sign in as admin / development-only
make demo     # http://localhost:8098, with demo data
make docs-dev # the documentation site
make check    # lint, race tests, and types, lint and tests of the interface
make web worker build e2e   # a browser against the real binary
make test-rdp # real remote desktops, in containers
make gen      # after a change of the API
```

More in [docs/development.md](docs/development.md).

## Documentation

| | |
| --- | --- |
| [Installation](docs/installation.md), [reverse proxy](docs/reverse-proxy.md) | getting it to run |
| [Connections](docs/connections.md), [credentials](docs/credentials.md), [network rules](docs/network-policies.md) | setting it up |
| [Security](docs/security.md) | what is protected from whom |
| [Architecture](docs/architecture.md), [IronRDP](docs/ironrdp.md), [capabilities](docs/ironrdp-capabilities.md) | how it works |
| [Troubleshooting](docs/troubleshooting.md) | when it does not |

All pages: `make docs-dev`, or the [docs](docs) directory.

## Licence

[Apache License 2.0](LICENSE). [NOTICE](NOTICE) names what is inside.
