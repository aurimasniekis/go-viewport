# Security

## What is protected from whom

| Somebody | could try to | What stops it |
| -------- | ------------ | ------------- |
| on the internet | use ViewPort as a way into the network | sign-in with second factor, limits on attempts, no session without an account |
| on another web page | use the browser of somebody signed in | strict `Origin` check of WebSockets, CSRF token, `SameSite` cookies, no framing |
| who reads logs or URLs | take over a session | tickets are used once, live 30 seconds, belong to one sign-in, and are not in the URL |
| with an account | reach other machines | the server decides the address; [network rules](network-policies.md) apply to the address that is connected |
| with an account | read a shared password | it is never returned, and [tied to machines](credentials.md) |
| with an account | do what a connection forbids | [restrictions](authorization.md) hold on the server and cannot be lifted by a session |
| running a remote machine | break into the server through RDP | a process for each session, see below |
| between server and machine | read or change the session | TLS, certificates checked before the password is sent, network level authentication required |
| with a stolen database | read passwords | they are sealed with a key that is kept elsewhere |
| with an API token or an assistant | see or control a desktop | tokens cannot start or attach to sessions |

## The process of a session

It reads data from a machine that nobody vouches for. So it

- gets the password through its standard input, not in its arguments, environment
  or a file, and wipes it after the logon,
- has an empty environment and none of the server's files, keys or database
  connections,
- writes no core dumps and cannot be attached to by a debugger (Linux),
- cannot open another connection, listen, or start a program once it is connected
  to the machine and before it signs in: a seccomp filter on Linux, a sandbox on
  macOS. Both are tested,
- ends with the server and when it stops answering.

It runs as the same user as the server and is not in a namespace of its own. A
flaw that gives an attacker code in it could read files of that user. In the
container that is the data directory. Keep the master key outside of it to limit
what that is worth.

## What is kept

The audit log has who did what, with a chain of hashes that shows tampering.
It never has passwords, tokens, clipboard text, key presses or pictures. Neither
do logs, events or metrics.

Machines and names of accounts are in the history. The name of a transferred file
is in the history for 30 days, since people look for it there.

## What you have to do

- Use HTTPS, and set `VIEWPORT_HTTP_TRUSTED_PROXIES` to the proxy only.
- Allow only the networks with your machines.
- Give people the weakest role that is enough, and turn on two-factor sign-in.
- Keep the master key and the backups in different places.

## Known limits

- Whoever can open a connection with a shared credential is signed in on the
  machine as that account. On the machine they are that account.
- The answer to a wrong password comes from the machine, and it may lock the
  account there. ViewPort does not repeat a refused password by itself.
- Files are not scanned for viruses.

## Security policy

<!--@include: ../SECURITY.md{3,}-->
