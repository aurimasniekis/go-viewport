# Implementation plan

What was planned, and where it stands. "Verified" means that a test does it from
the outside; [Testing](testing.md) says how.

| Phase | State |
| ----- | ----- |
| 0 Discovery | done: [IronRDP](ironrdp.md), [capabilities](ironrdp-capabilities.md), [decision](adr/0001-native-worker.md) |
| 1 RDP validation | verified with xrdp and FreeRDP, **not with Windows** |
| 2 Foundation: accounts, storage, settings | verified |
| 3 First complete session | verified |
| 4 Library, folders, profiles, credentials, import | verified through the API; pages by their own tests |
| 5 Desktop: size, quality, input | verified |
| 6 Clipboard and files | verified |
| 7 Phones and touch | verified with emulated phones only |
| 8 Reliability and network | verified: broken lines, proxies, slow lines. Not Cloudflare. |
| 9 Sound | verified. No microphone. |
| 10 MCP, Pulse, Terraform | verified; Terraform with the real provider |
| 11 Production | image verified on arm64. Releases are configured and have not run. |

## Next

1. Windows 11 and Windows Server: sign-in, NLA, graphics pipeline, H.264, scale,
   Unicode input, files.
2. A real phone, and Safari.
3. Cloudflare Tunnel.
4. A server with many sessions.

## Later

- Pass H.264 to the browser's decoder instead of encoding again.
- Pictures in the clipboard, folders in transfers.
- A microphone with clear consent.
- Remote Desktop Gateway.
