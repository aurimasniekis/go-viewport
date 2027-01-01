# Compatibility

## Browsers

A browser from 2024 or later, over **HTTPS** or on localhost. Without HTTPS the
browser allows neither clipboard nor sound, and no H.264.

| | Chrome, Edge (Chromium) | Firefox | Safari (WebKit) |
| - | ----------------------- | ------- | --------------- |
| Desktop, keyboard, mouse, live size | yes | yes | yes |
| Clipboard text both ways | yes | yes, after a click | by button |
| Files both ways | yes | yes | yes |
| Reload and return to the same desktop | yes | yes | yes |
| H.264 of the machine as it is | yes | not on a Mac | up to 9.4 million pixels |
| Installed as an app | yes | steps for Android | yes, on the Home Screen or in the Dock |

[Sound](audio.md) plays in Chrome, Edge and Firefox. Phones and tablets have
[touch gestures](touch.md), the screen keyboard and a [bar of extra keys](mobile.md).
The steps to install an app in each browser are in [Apps](apps.md).

A browser that cannot take the H.264 of the machine gets the desktop as ViewPort
encodes it. There is nothing to choose: the statistics of the toolbar say who
encodes.

## Machines

ViewPort speaks standard RDP through [IronRDP](ironrdp.md). It works with:

| Server | Sign-in | Picture |
| ------ | ------- | ------- |
| Windows | network level authentication | |
| xrdp 0.10 on Linux | TLS | changes its size live |
| FreeRDP shadow server | network level authentication | H.264 |
| [macrdp](troubleshooting.md#remote-desktop-of-a-mac-macrdp) on macOS | | H.264 |

What depends on the server is in the [capabilities](ironrdp-capabilities.md), and how
it is tested in [Testing](testing.md). If a machine makes trouble, please
[open an issue](https://github.com/aurimasniekis/go-viewport/issues) with its name and
version.
