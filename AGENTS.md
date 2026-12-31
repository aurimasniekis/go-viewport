# Working on ViewPort

For people and coding agents. Read [docs/architecture.md](docs/architecture.md)
first.

- Generic server code belongs in go-x, generic interface code in ts-x-ui. Here
  is only composition and the product.
- Do not copy a component to change it. See [docs/customization.md](docs/customization.md).
- Every operation has a rule. Hiding something in the interface is not one.
- Changes go through a `store` transaction and `Record`.
- Never return a secret, log one, or overwrite a stored one with an empty value.
- RDP belongs in `native/viewport-worker`, on top of IronRDP. The protocol to it is
  written down three times: `internal/rdp/proto.go`, `proto.rs` and `wire.ts`.
- `web/src/desktop` does not import React.
- What a connection forbids holds on the server, for every message.
- Say "verified" only for what a real session did. See [docs/testing.md](docs/testing.md).
- Released migrations are never edited.
- A new module gets demo data in `cmd/demo/data.go`, a new page of the docs a line
  in `docs/.vitepress/config.ts`.
- No path of your machine in committed files: no `replace`, no `link:`.
- Generated files (`*.gen.ts`, `api/`, `docs/reference/`) come from `make gen`.

Before you finish: `make gen check`, then `make web worker build e2e`, and
`make test-rdp` when a session is touched. Look at the
pictures in `web/test-results/pictures`.

Write plain, short sentences. Interface text says what happened and what to do
next. Comments say why, not what.
