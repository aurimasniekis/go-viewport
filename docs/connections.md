# Connections

The library holds the machines people connect to. **Quick connect** opens one
that is not in the library; an administrator can turn it off in Settings →
Network.

## Personal and shared

A personal connection is seen by its owner only. A shared one is seen by
everyone its access list names, by role or person. Without a list, the folder's
access counts, and without one there, everyone may see it. Moving a connection
from one to the other is not possible; duplicate it instead.

## Several addresses

A machine can have more than one name or address, such as one for the cable and
one for Wi-Fi. Enter the first under **Machine**, then choose **Add an address**.
A connection takes five besides the first, all on the same port. The arrows change
the order.

ViewPort tries them from the top:

- The next address is tried when one cannot be reached: the name is not found, or
  nothing answers, or the connection is refused. An address that the
  [network rules](network-policies.md) or the [credential](credentials.md) do not
  allow is skipped.
- Once a machine answers, no other address is tried. A wrong password, a
  certificate that is not trusted or a refused account ends the attempt there.
- When a broken line is mended, the address that worked last comes first.
- A session that is open does not use an address that was added after it began.

The session shows which address is tried, and the **Options** part of the side
panel which one is in use. The library shows the first address and how many more
there are. The search finds a connection by any of them.

**Certificates.** Trust is for one address. Each one asks once, also when they all
lead to the same machine. See [Certificates](certificates.md).

**Passwords.** A password you saved goes only to the addresses the connection had
then. After an address was added, ViewPort offers **Enter the password again**.
A shared credential has to allow every address.

### A laptop in and out of its dock

The laptop is `laptop-dock.example.com` on the cable of the dock and
`laptop.example.com` on Wi-Fi.

1. Enter `laptop-dock.example.com` under **Machine** and add `laptop.example.com`.
2. With the laptop in the dock, connect once and trust the certificate.
3. Take it out of the dock, connect once more and trust the certificate again.

From then on the same connection works in both places. In the dock the cable is
used. Out of it, ViewPort waits a few seconds for the cable address and goes on to
Wi-Fi. If the line breaks when you lift the laptop out, the session comes back
over Wi-Fi.

When no address answers, check that the machine is on and on a network that the
ViewPort server reaches. Then try again.

## Finding one

- The search looks at name, description, every address, tags and folder. `⌘K` or `Ctrl K` finds
  connections from every page.
- Favorites come first, in the order you give them. One that is archived, or that
  you may not see for a while, comes back in its place. Changing the order moves
  only the ones you see. Only the star takes a favorite out.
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

In an app on the Home Screen of an iPhone or iPad, **Save as an .rdp file** and
**Export** load the file in the app first. Then "Share" hands it to the share
sheet.

An import shows first what it will do: what is used, what ViewPort has no use
for, and what lowers security, such as a file that turns off network level
authentication. Passwords are never exported, and one in an `.rdp` file is not
read: it can only be decrypted on the computer that wrote it.
