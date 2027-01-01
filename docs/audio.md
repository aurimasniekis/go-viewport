# Sound

The connection decides where sound is played: in the browser, on the remote
machine or not at all. The toolbar has mute and volume.

Sound is sent uncompressed as 16-bit PCM, about 1.4 Mbit/s for CD quality. The
quality "Low bandwidth" asks the machine for less. About a tenth of a second is
buffered; if the line lags behind, sound is dropped instead of being late.

Browsers start sound only after a click, a tap or a key in the page, and only over
**HTTPS** or on localhost. Sound and picture are not kept in step exactly.

ViewPort takes the sound of the dynamic channel, which Windows 8 and later try
first, and of the older static one. If a machine sends on both, it is heard once.
16-bit PCM is preferred. ADPCM, A-law, µ-law and GSM are decoded when a machine
offers no PCM. AAC and Opus are not.

Windows sends sound on the static channel only to a client that also has the channel for
devices. ViewPort opens it for that and announces no device: no drives, printers,
smart cards or ports.

## What the statistics say

Open "Statistics" in the toolbar while the machine plays something. The line
"Sound" names the first thing in the way:

| Sound | What it means |
| ----- | ------------- |
| Not played in the browser | The connection plays sound on the machine or not at all. Change it in the connection. |
| The machine offers none | Nothing came from the machine. Sound is off there, or a policy forbids it. |
| No common format: the machine offers … | The machine has only codecs that ViewPort cannot decode, such as AAC. |
| PCM 44.1 kHz stereo, nothing received | Both agreed, but the machine has sent nothing so far. |
| … N blocks could not be decoded | Sound arrives, but ViewPort cannot read it. Only the older codecs can do this. |
| Waiting for a click | The browser wants a click, a tap or a key first. |
| Needs HTTPS | The page was opened without HTTPS. |
| The browser cannot play it | The console of the browser says why. |
| Muted | Sound is muted in the toolbar. |
| Playing | The browser plays it. Look at the volume of your device. |

The number of blocks grows while sound arrives.

The log of the server has a line "rdp worker" with the channel, the formats the
machine offered and the ones that were chosen, each time they are agreed on anew.

A block that cannot be decoded gives one warning there, once for each agreement.
A session writes at most 20 such lines.

**Microphone**: not offered. A microphone that opens because a remote machine asks
needs a clear consent in the browser first. It is on the [roadmap](roadmap.md).
