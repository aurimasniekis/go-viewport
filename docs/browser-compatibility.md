# Browsers

A browser from 2024 or later. What the tests did, against xrdp:

| | Chromium | Firefox | WebKit |
| - | -------- | ------- | ------ |
| Connecting, keys, mouse, live size | yes | yes | yes |
| Clipboard text both ways | yes | yes | yes, by button |
| Files both ways | yes | yes | yes |
| Reload and return | yes | yes | yes |
| Sound | yes | yes | not tested |
| Touch gestures | yes, as Android | – | not tested |
| Screen keyboard and key bar | yes, as Android | – | yes, as iPhone |

The tests use the engines that Playwright brings, on a computer. Safari itself,
and real phones and tablets, were not tested.

HTTPS, or localhost, is needed for the clipboard, for sound, and for H.264.

H.264 of the machine is passed on only to a browser that decodes it in the right
colours. Chrome does. Firefox on a Mac does not, so it gets the desktop as ViewPort
encodes it. WebKit passed a test of its decoder, but not above 9.4 million pixels.
Nobody has to choose: the statistics of the toolbar say who encoded.
