# Configuration

There are two places.

**The file `viewport.yaml` or environment variables** hold what is needed to start:
address, data directory, keys, single sign-on, which modules are on. All of them
are in the [reference](reference/environment.md); `viewport config` prints an
example. A variable wins over the file, and every secret can come from a file with
`_FILE`.

**Settings in the interface** hold what can change while it runs, and what a
person should be able to look up. They are in the audit log.

| Page | What |
| ---- | ---- |
| Remote desktop | your own preferences |
| Profiles, Credentials, Certificates | what connections use |
| Network | which machines may be reached, Quick connect |
| Policy | what no connection can go beyond |
| Sessions | limits of number, time and size |
| Retention | how long history is kept: sessions 180 days, transfers 30, audit 180 |

Two settings are fixed: the server pings browsers every 25 seconds, and waits 15
for an answer.
