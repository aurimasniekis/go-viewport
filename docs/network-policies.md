# Network rules

Settings → Network says which machines ViewPort may connect to. The rules count
for every connection, also shared ones and Quick connect.

| Rule | Default |
| ---- | ------- |
| Allowed hosts, denied hosts | none: every host the networks allow |
| Allowed networks, denied networks | none: every private and public one |
| Allowed ports | 3389 |
| The machine ViewPort runs on | not allowed |
| Quick connect | allowed |

A denied entry always wins. Link-local addresses, which include the metadata
services of clouds, and multicast are refused whatever the rules say.

A name is looked up once. Every address it has must be allowed, and the session
connects to the address that was checked, so a name cannot change in between.
Once connected, the process of the session cannot open another connection.

On a server that can be reached from the internet, set the allowed networks. The
person asking for a connection decides where it goes; the rules decide whether it
may.
