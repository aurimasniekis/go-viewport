# Capabilities

What RDP offers, what the pinned IronRDP (`c97ed26535d3`) has of it, and what
works in ViewPort.

- **Upstream**: whether IronRDP has it at that commit, by its source and its
  documentation. We did not try what ViewPort does not use.
- **Verified**: a session from a browser to a remote desktop did it in our tests.
  The servers were xrdp 0.10.1 on Debian (TLS, no NLA) and FreeRDP's shadow
  server (NLA). See [Testing](testing.md).
- **Built**: ViewPort has it, but no server we test with exercises it.

::: warning Windows
No test ran against Windows. "Verified" means the two servers above.
:::

## The connection

| Capability | Upstream | ViewPort | Depends on |
| ---------- | -------- | -------- | ---------- |
| TLS | yes | Verified | |
| NLA with a password | yes | Verified | server |
| NLA with Kerberos | yes | Not configured, not tested | domain |
| Smart card, Entra ID, Remote Guard | yes | No | server |
| Certificate pinned by its fingerprint | callback | Verified | |
| Certificate of an authority | callback | Built | |
| Administrative session, load balancing token | yes | Built | server |
| Redirection by a broker | yes | Refused, see [IronRDP](ironrdp.md) | |
| Remote Desktop Gateway | yes | No | |
| UDP | yes | No | network |
| RDCleanPath | yes | Not needed | |

## The picture

| Capability | Upstream | ViewPort | Depends on |
| ---------- | -------- | -------- | ---------- |
| Bitmaps, RemoteFX | yes | Verified | server |
| Graphics pipeline with progressive codecs | yes | Built | server |
| H.264 (AVC420) | yes, with OpenH264 | Verified with FreeRDP; passed on to browsers that decode it | server, HTTPS |
| H.264 (AVC444) | yes, with OpenH264 | Built; always decoded by ViewPort | server |
| Pointer shapes | yes | Verified | |
| Change of size in a running session | yes | Verified with xrdp | server |
| Scale factor | yes | Built; xrdp ignores it | server |
| Several monitors | yes | No | browser |
| RemoteApp windows | yes | No | server |
| A program instead of the desktop | yes | Built | server |

## Input

| Capability | Upstream | ViewPort | Depends on |
| ---------- | -------- | -------- | ---------- |
| Keys by position | yes | Verified | browser |
| Characters | yes | Verified for characters the server's layout has | server |
| Lock keys | yes | Built | |
| Mouse buttons and movement | yes | Verified | |
| Wheel, side buttons | yes | Built | |
| Touch sent as touch | yes | No: touch becomes mouse input | |
| Pause/Break | no way found in the library used | No | |

## Data and devices

| Capability | Upstream | ViewPort | Depends on |
| ---------- | -------- | -------- | ---------- |
| Clipboard text | yes | Verified, both directions | |
| Clipboard pictures and HTML | formats are passed on | No | browser |
| Files through the clipboard | yes | Verified, both directions; no folders | server |
| Drives | yes | No | |
| Sound output | yes | Verified in Chromium and Firefox | browser |
| Microphone | yes | No, see [Audio](audio.md) | |
| Printers | yes | No | |
| Cameras | on Windows | No | |
| USB, security keys | yes | No | |
