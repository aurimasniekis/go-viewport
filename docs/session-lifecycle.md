# The life of a session

```text
          ┌────────── reconnecting ◀─┐ the line to the machine breaks
          ▼                          │
start ▶ connecting ───────────▶ connected ◀──▶ detached
          │                          │            │ nobody came back in time
          ▼                          ▼            ▼
        failed                         ended
```

- **Connecting** covers the network, TLS and the logon. IronRDP does not say
  which of them it is doing.
- **Detached**: no browser is attached. The desktop goes on, the picture is no
  longer sent. After 60 seconds the session ends. When a browser returns it gets
  the whole picture and the size of its window.
- **Reconnecting**: ViewPort signs in again, up to 5 times, waiting from 1 to 15
  seconds. The remote machine decides whether the same desktop comes back.
- **Failed**: a session waits 2 minutes, so that a certificate can be trusted or
  a password corrected without starting over.

Keys pressed while the line was broken are dropped, never sent later. After a
reconnect, xrdp can ignore keys for a moment.

## Four ways to leave

| | The RDP connection | Programs on the machine |
| --- | --- | --- |
| Close the window | goes on for the grace time | go on |
| Disconnect | ends | go on, as the machine is set up |
| Sign out on the machine | ends | end |
| End session (an administrator) | ends | go on |

## Limits

All are in Settings → Sessions.

| Limit | Default |
| ----- | ------- |
| Sessions at the same time | 10 |
| Sessions of one person | 3 |
| Sessions to one machine | no limit |
| Time without a browser | 60 s |
| Time without keyboard, mouse or touch | 30 min |
| Longest session | 12 h |

Before a time limit ends a session, a message says so a minute ahead.

## When rights change

Every 5 seconds the server checks open sessions again. A session ends when the
person was disabled, may no longer connect or see the connection, or when the
rules no longer allow the machine. Signing out closes the window's connection to
the session at once.

One window controls a session. Opening it in a second window takes it over.
Several people in one session are not supported.

A restart of the server ends every session. The programs on the remote machines
go on, as with any disconnect.
