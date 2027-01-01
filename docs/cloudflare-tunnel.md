# Cloudflare Tunnel

::: warning Hardly tested
One short session ran through a quick tunnel of Cloudflare, with picture and
pointer. The rest of what is below follows from Cloudflare's documentation and from
the tests behind other proxies.
:::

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

Why it should work:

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

## How to check yours

Connect, leave the desktop alone for five minutes, send a file of 200 MB, switch
the network of a phone during a session. If something of that fails, please
report it.
