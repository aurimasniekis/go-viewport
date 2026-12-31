# Sound

The connection decides where sound is played: in the browser, on the remote
machine or not at all. The toolbar has mute and volume.

Sound is sent uncompressed as 16-bit PCM, about 1.4 Mbit/s for CD quality. The
quality "Low bandwidth" asks the machine for less. About a tenth of a second is
buffered; if the line lags behind, sound is dropped instead of being late.

Browsers start sound only after a click or key in the page. Sound and picture are
not kept in step exactly.

Tested in Chromium and Firefox with xrdp. In WebKit it was not: the test browser
has no sound device.

**Microphone**: not offered. IronRDP can do it, but only a server that asks for it
could test it, and a microphone that opens because a remote machine asks needs a
clear consent in the browser first.
