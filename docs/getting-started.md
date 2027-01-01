# Try it

## With demo data

With Go 1.27, Rust 1.94, a C++ compiler, Node 24 and pnpm 11:

```sh
make demo
```

This starts the server with made-up accounts and data on
<http://localhost:8198> and prints how to sign in. Change what you like: it is
all gone when you stop it. The machines in it do not exist; add one of your own to
see a desktop.

## With your own

```sh
docker run --rm -p 127.0.0.1:8090:8090 -v viewport-data:/data \
  -e VIEWPORT_HTTP_EXTERNAL_URL=http://localhost:8090 aurimasniekis/viewport:0.1
```

Open <http://localhost:8090>. While there is no account, the server logs a
one-time token for the setup page, where you create the first administrator.

Then add a connection, and open it. To keep it running, and to reach it from other
devices, go on with the [installation](installation.md): for the clipboard, sound and
H.264 the browser wants HTTPS.
