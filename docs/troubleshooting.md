# Troubleshooting

ViewPort says what went wrong and what to do, and keeps it in the history. Here is
what lies behind the messages.

| Message is about | Usual reason |
| ---------------- | ------------ |
| the name has no address | the server's DNS does not know it. In a container, try the address. |
| refused, not reachable, timeout | remote desktop is off there, a firewall, or no route from the **server** to the machine |
| not allowed | [Network rules](network-policies.md). Port 3389 is the only one allowed at first. |
| the certificate | [Certificates](certificates.md) |
| network level authentication | the machine does not offer it, as most xrdp servers. Turn off "Require network level authentication" for that connection if you accept that. |
| user name or password | with a domain: `DOMAIN\name`, or the field for it |
| the account | it is locked, expired, or may not sign in remotely |
| redirected | a connection broker; enter the machine itself |

## It connects, then breaks

- **After a minute, every time**: a proxy closes quiet connections earlier than 30
  seconds, or does not pass WebSockets.
- **Sessions are refused, but signing in works**: `VIEWPORT_HTTP_EXTERNAL_URL` is
  not the address in the browser.
- **When the window changes its size**, with FreeRDP's shadow server: use a fixed
  size, see [IronRDP](ironrdp.md).

## Things that do not work

- **Pasting files into xrdp**: it shows them in a FUSE file system, so it needs
  `/dev/fuse` and may have to be started with more rights in a container.
- **ą, č, ę with xrdp**: see [Keyboard](keyboard.md).
- **Small text on a high-density screen**: the machine ignores the scale. Turn off
  "Use every pixel" for the connection.
- **Copying does not reach your clipboard**: the page is not on HTTPS, or the
  browser wants a click first. Use the button in the clipboard panel.
- **No sound**: click into the desktop once. Browsers want that.

## Remote desktop of a Mac (macrdp)

Leave **HiDPI off in macrdp** (`HIDPI=0`) and "Sharp on high-density screens" on in
ViewPort. ViewPort asks for exactly the pixels of your window, and macrdp takes them
from the Retina screen, so text is sharp. With HiDPI on, macrdp ignores the size that
was asked for and sends its whole screen: 11 million pixels for a MacBook Pro,
four times the work for every change, and then the browser makes it small again.

It works with HiDPI too. Open ViewPort over **HTTPS** and in Chrome: then the H.264 of
macrdp goes to the browser as it is, and the server has almost nothing to do. The
statistics of the toolbar say "Encoded by: The machine (H.264)". Without HTTPS, or in
a browser that cannot do it, every session wants a fast line and at least two
processor cores.

## Looking closer

- Settings → Health says whether the worker was found and which version it is.
- The statistics of the toolbar show delay, frames and data, and which of them are
  measured.
- `VIEWPORT_LOG_LEVEL=debug` logs more. Passwords and clipboard text are never in
  it.
