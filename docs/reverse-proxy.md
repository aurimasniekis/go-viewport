# Behind a reverse proxy

Set two things on ViewPort:

```sh
VIEWPORT_HTTP_EXTERNAL_URL=https://desktops.example.com   # what people type
VIEWPORT_HTTP_TRUSTED_PROXIES=10.0.0.5/32                 # where the proxy connects from
```

The first one decides which origin a browser may come from. If it is wrong,
signing in works or not, but sessions are refused. `X-Forwarded-For` is believed
only from the second. Without it everybody has the address of the proxy and
shares the limits that are counted per address, such as the one on the icons of
installable apps.

The proxy has to pass WebSockets, take bodies of 2 MiB, leave a quiet connection
open for 60 seconds or longer, and not collect answers before it sends them.

## Caddy

```text
desktops.example.com {
	reverse_proxy 127.0.0.1:8090
}
```

## Nginx

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name desktops.example.com;
    # ssl_certificate …

    client_max_body_size 4m;

    location / {
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 90s;
        proxy_send_timeout 90s;
        proxy_buffering off;
        proxy_request_buffering off;
    }
}
```

## Traefik

```yaml
http:
  routers:
    viewport:
      rule: Host(`desktops.example.com`)
      entryPoints: [websecure]
      service: viewport
      tls: {}
  services:
    viewport:
      loadBalancer:
        servers:
          - url: http://127.0.0.1:8090
```

## How this is tested

`make test-proxy` runs the container image directly and behind each of the three,
with a real desktop: connecting, input, clipboard, files of several MiB, reload
and sound. Caddy with TLS, the others without. The files are in `test/proxy`.
Versions: Caddy 2.11, Nginx stable, Traefik 3.8.

[Cloudflare Tunnel](cloudflare-tunnel.md) has its own page.
