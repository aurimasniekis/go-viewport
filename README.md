# ViewPort

Browser-based remote desktop access.

One Go binary with the interface inside, and one SQLite file.

- Accounts, roles, sessions, two-factor sign-in, single sign-on (OpenID Connect), API tokens
- Settings with sealed secrets, audit log with a hash chain, background jobs, storage cleanup with preview, health, metrics
- Changes appear live in every open window
- Optional: MCP server, webhooks, Pulse, Terraform through TerraLink

## Try it

```sh
make demo
```

This starts it with made-up accounts and data on <http://localhost:8098> and
prints how to sign in. Everything is gone when you stop it.

## Run it

```sh
make web build
./bin/viewport serve
```

Open <http://127.0.0.1:8090>. While there is no account, the log has a one-time
token for the setup page. With Docker: `make docker`, then see `compose.yaml`.

Everything is configured with `viewport.yaml` or environment variables:
[docs/reference/environment.md](docs/reference/environment.md). Back up the data
directory **with its master key**; without the key stored secrets are lost.
`make backup` copies the database while the server runs.

## Develop

Go 1.27, Node 24 and pnpm 11.

```sh
make dev      # http://127.0.0.1:5173, without data; sign in as admin / development-only
make demo     # http://localhost:8098, with demo data
make docs-dev # the documentation site
make check    # lint, race tests, and types, lint and tests of the interface
make web build e2e   # a browser against the real binary
make gen      # after a change of the API
```

More in [docs/development.md](docs/development.md).

## Documentation

| | |
| --- | --- |
| [Architecture](docs/architecture.md) | how it is put together, and why |
| [Backend modules](docs/backend-modules.md) | packages, and how to add a module |
| [Frontend modules](docs/frontend-modules.md) | pages, and how to add one |
| [Customization](docs/customization.md) | theme, shell, tables, pages |
| [Integration contracts](docs/integration-contracts.md) | what the API promises |
| [Security](SECURITY.md) | the security model |

MIT licensed.
