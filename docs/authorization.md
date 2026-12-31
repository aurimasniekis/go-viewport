# Permissions

A permission is `object:action`. A role holds the permissions of the weaker ones
as well. Tokens can be given fewer.

| Permission | Allows | From role |
| ---------- | ------ | --------- |
| `connections:read` | See connections, and one's own sessions | Viewer |
| `connections:connect` | Open connections | Viewer |
| `sessions:control` | Use keyboard and mouse in a session | Viewer |
| `clipboard:send` | Send clipboard text to a remote machine | Viewer |
| `clipboard:receive` | Receive clipboard text from a remote machine | Viewer |
| `files:upload` | Send files to a remote machine | Viewer |
| `files:download` | Fetch files from a remote machine | Viewer |
| `audio:output` | Hear the sound of a remote machine | Viewer |
| `credentials:use` | Use shared credentials, without seeing the password | Viewer |
| `credentials:personal` | Save credentials of one's own | Viewer |
| `connections:personal` | Have connections and folders of one's own | Editor |
| `connections:quick` | Connect to machines that are not in the library | Editor |
| `connections:write` | Create, change and delete shared connections | Editor |
| `folders:manage` | Manage shared folders | Editor |
| `profiles:manage` | Manage connection profiles | Editor |
| `connections:all` | See every shared connection, whatever its access list | Admin |
| `credentials:manage` | Manage shared credentials | Admin |
| `certificates:trust` | Decide which certificates of machines are trusted | Admin |
| `sessions:read-all` | See everybody's sessions and history | Admin |
| `sessions:terminate` | End everybody's sessions | Admin |

The server checks every one of them, also inside a running session: without
`sessions:control` the keys and the mouse of a browser are dropped, whatever the
interface shows.

**Who sees a connection** is a second question, answered by its access list.
Somebody needs both.

**What a connection forbids, nobody can lift who only uses it.** If the
connection, its folder or its profile turns off clipboard, files or sound, or is
set to view only, neither a person's preferences nor a choice during the session
can turn it on. They can always choose less. Whoever may edit the connection can
change it there, and the change is in the audit log.

To let somebody look at a machine without touching it, set the connection to view
only and turn off its clipboard and files. For two groups of people make two
connections, with different access lists.
