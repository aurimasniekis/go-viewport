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

HTTPS, or localhost, is needed for the clipboard and for sound.
