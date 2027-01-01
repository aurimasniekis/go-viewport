# Certificates

Most machines have a certificate they signed themselves, so no authority vouches
for them. ViewPort then shows the fingerprint and asks somebody who may decide,
which needs `certificates:trust`. The password has not been sent at that point.

To check the fingerprint on a Windows machine, open `certlm.msc` → Remote Desktop
→ Certificates → Details → Thumbprint. Windows shows SHA-1 there; for SHA-256:

```powershell
Get-ChildItem 'Cert:\LocalMachine\Remote Desktop' | ForEach-Object { $_.GetCertHashString('SHA256') }
```

- A trusted certificate is trusted for that name and port only. A connection with
  [several addresses](connections.md#several-addresses) asks once for each.
- If a machine shows **another** certificate than the trusted one, the connection
  stops, an event is recorded, and somebody has to decide again. It can be a
  renewed certificate or somebody in between.
- Certificates of an authority the system knows are accepted without asking.
  `VIEWPORT_RDP_CA_FILE` names your own authorities (Linux).
- The option "Only trusted certificates" asks even then.
- Trusted certificates can be entered ahead, in Settings → Certificates or with
  [Terraform](terralink.md).

There is no switch that accepts everything.
