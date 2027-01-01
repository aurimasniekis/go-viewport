# Cloudflare Tunnel

A tunnel puts ViewPort on the internet over HTTPS without opening a port. The server
connects out to Cloudflare, and people open your host name.

```yaml
# cloudflared
tunnel: <id>
credentials-file: /etc/cloudflared/<id>.json
ingress:
  - hostname: desktops.example.com
    service: http://127.0.0.1:8090
  - service: http_status:404
```

```sh
VIEWPORT_HTTP_EXTERNAL_URL=https://desktops.example.com
VIEWPORT_HTTP_TRUSTED_PROXIES=127.0.0.1/32
```

How ViewPort fits Cloudflare's limits:

- One host name and one origin carry the page, the API and the WebSocket.
- A sign of life every 25 seconds stays below the idle limit of 100 seconds.
- A piece of an upload has 2 MiB, far below the limit for bodies.
- When Cloudflare restarts an edge server, WebSockets are cut. The browser
  attaches again within the grace time, and the desktop goes on.

## With Access

Access can ask people to sign in before they reach ViewPort. It has to cover the
whole host name. ViewPort does not read what Access says about the person: they
sign in to ViewPort as well. With the same identity provider for both that is one
more click.

When Access ends its own session, requests are answered with its sign-in page;
reload the page then.

## To try it quickly

A quick tunnel needs no account and gives a random address until you stop it:

```sh
cloudflared tunnel --url http://127.0.0.1:8198
make demo DEMO_FLAGS="-url https://<the address it printed>"
```

Everyone who finds the address can sign in to the demo, so stop it when you are done
and do not save a real password in it.
