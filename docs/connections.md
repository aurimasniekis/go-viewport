# Connections

The library holds the machines people connect to. **Quick connect** opens one
that is not in the library; an administrator can turn it off in Settings →
Network.

## Personal and shared

A personal connection is seen by its owner only. A shared one is seen by
everyone its access list names, by role or person. Without a list, the folder's
access counts, and without one there, everyone may see it. Moving a connection
from one to the other is not possible; duplicate it instead.

## Finding one

- The search looks at name, machine, tags and folder. `⌘K` or `Ctrl K` finds
  connections from every page.
- Favorites come first, in the order you give them.
- Folders can hold folders. A folder can carry options, which everything in it
  inherits.
- An archived connection keeps its history and is not shown.

## Options

Every tab of the editor shows where a value comes from. The last one that is set
wins:

1. the defaults of ViewPort
2. the [profile](connection-profiles.md)
3. the folders, from the top down
4. the connection
5. your own preferences, for things that are about you: keyboard, touch, quality
6. what you change during the session

The installation's policy comes on top and cannot be passed by any of them.

## Import and export

| Format | In | Out |
| ------ | -- | --- |
| `.rdp` | yes, several at once | one connection |
| JSON, YAML | yes | everything you may see |

An import shows first what it will do: what is used, what ViewPort has no use
for, and what lowers security, such as a file that turns off network level
authentication. Passwords are never exported, and one in an `.rdp` file is not
read: it can only be decrypted on the computer that wrote it.
