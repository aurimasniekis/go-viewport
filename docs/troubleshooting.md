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
- **No sound**: see [below](#no-sound).

## No sound

Play something on the machine, open "Statistics" in the toolbar and read the line
"Sound". Then check in this order. [Sound](audio.md#what-the-statistics-say)
explains every text of the line.

1. **"Not played in the browser"**: set the sound of the connection to the browser.
2. **"The machine offers none"**: on Windows, look whether a policy forbids audio
   redirection, and whether the service "Windows Audio" runs. In macrdp, sound has to
   be on.
3. **"No common format"**: the line names what the machine offers. Please
   [open an issue](https://github.com/aurimasniekis/go-viewport/issues) with it.
4. **"nothing received"** while something plays: the machine sends nothing. On
   Windows, look whether "Remote Audio" is its output and not muted. For a Mac see
   [below](#remote-desktop-of-a-mac-macrdp).
   **"blocks could not be decoded"**: sound arrives, but in a codec ViewPort cannot
   read. Please [open an issue](https://github.com/aurimasniekis/go-viewport/issues)
   with the line.
5. **"Waiting for a click"**: click or tap into the desktop once.
6. **"Needs HTTPS"**: open ViewPort over HTTPS.
7. **"Muted"** or **"Playing"** and still silence: look at mute and volume in the
   toolbar, then at the volume and the output of your own device.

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

**No sound from macrdp**, and the statistics say "nothing received": look at the
version of macrdp first. Before 0.17.1 its sound could stay silent for a whole session
after the size of the desktop changed, and ViewPort changes it
([release history](https://github.com/clintcan/macrdp/blob/main/docs/release-history.md),
#368). 0.17.1 and later do
not have that fault. macrdp also needs the
permission for screen recording, and sends nothing while the Mac is silent.

## Looking closer

- Settings → Health says whether the worker was found and which version it is.
- The statistics of the toolbar show delay, frames and data, and which of them are
  measured.
- `VIEWPORT_LOG_LEVEL=debug` logs more. Passwords and clipboard text are never in
  it.
