# Pulse

With `VIEWPORT_FEATURES_PULSE=true` and Settings → Pulse, ViewPort publishes what
happens, to `<prefix>.<kind>.<action>`. The same events can go to webhooks.

| Event | When |
| ----- | ---- |
| `connection.created` | A connection was added to the library. |
| `connection.updated` | A connection was changed. |
| `connection.deleted` | A connection was deleted. |
| `session.created` | Somebody asked for a session. |
| `session.connected` | A session reached the remote desktop. |
| `session.detached` | The browser of a session went away; the session goes on for a while. |
| `session.resumed` | A browser came back to a session. |
| `session.disconnected` | A session ended. |
| `session.failed` | A session could not connect or broke. |
| `session.expired` | A session ended because of a time limit. |
| `transfer.started` | A file transfer began. The event does not name the file. |
| `transfer.completed` | A file transfer was completed. |
| `transfer.failed` | A file transfer failed or was canceled. |
| `certificate.changed` | A machine showed another certificate than the trusted one. |
| `access.denied` | Somebody tried to connect to what the rules do not allow. |

Events are written in the same transaction as the change and sent afterwards, so
none is lost when Pulse is away and none is sent for something that did not
happen. They hold the IDs of the connection and the person, and the result. They never hold passwords,
tokens, clipboard text, key presses, names of files or anything from a desktop.
