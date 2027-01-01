# Changelog

This project follows [Semantic Versioning](https://semver.org).

## Unreleased

## 0.1.1 - 2027-01-01

Saving works behind a proxy that compresses answers, such as Nginx with gzip, Caddy with `encode` or Cloudflare. Such a proxy rewrites the entity tag, and every save was refused as if somebody else had changed the thing. This holds for everything that is edited, also through the API.

## 0.1.0 - 2027-01-01

The first release: remote desktops over RDP in the browser, from your own server.

- **Library** of connections with folders, tags, favorites, profiles, Quick connect
  and import of `.rdp` files
- **Several addresses** for one machine, such as cable and Wi-Fi: when the first cannot
  be reached, the next one is tried, also when a broken line is mended
- **Desktop** that follows the size of the window and comes back after a reload or a
  broken line, several in one window
- **Picture** that adapts to the line; H.264 of the machine goes to the browser as it
  is when the browser can decode it
- **Clipboard, files and sound**, each of which can be turned off
- **Phones and tablets** with a touchpad mode, pinch to zoom and a bar of extra keys
- **Credentials** that are shared without being shown, or remembered for yourself
- **Rules** for machines, certificates and what a session may do; two-factor sign-in,
  OpenID Connect, roles and an audit log
- **For other systems**: API, MCP, webhooks, Pulse, Prometheus and Terraform through
  TerraLink
