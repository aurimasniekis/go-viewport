# Credentials

| Kind | The password | Who |
| ---- | ------------ | --- |
| Ask every time | is typed and forgotten when the session ends | everyone |
| User name only | is asked, the name is filled in | everyone |
| Remembered | is saved, encrypted, when you choose "Remember the password" | everyone, each for themselves |
| Personal | is saved, encrypted | its owner |
| Shared | is saved, encrypted | whoever may use it, for the machines it is for |
| External | is in a file that something else puts there | as shared |

A saved password is never shown again, not in the interface, the API, an export,
a log or Terraform's state. The browser does not get it either: the server gives
it to the process of the session.

**Remember the password** is where you type it. It is saved once the machine took
it, for you and this connection, also when the connection is shared. It becomes a
credential of your own under Settings → Credentials; delete it there to be asked
again. When the machine refuses it later, type the new one and choose it again.
When somebody changes the address of the connection, you are asked again too: the
password never goes to another machine. It needs `credentials:personal`.

An older xrdp server without network level authentication does not say whether a
password was right. There a wrong one can be saved.

**Using is not managing.** `credentials:use` lets somebody connect with a shared
credential. Changing one needs `credentials:manage`.

**A credential is tied to machines.** A shared credential lists hosts, such as
`*.office.example.com`. Somebody who can edit connections cannot point one at a
machine of their own to collect the password. Using a credential for another host
needs `credentials:manage`.

## External passwords

Set `VIEWPORT_RDP_SECRETS_DIR` to a directory with one file for each password,
such as mounted secrets. The credential names the file. It is read at every
connection, so a rotated password is used at once.

## Encryption

Passwords are sealed with the master key: `VIEWPORT_SECRETS_MASTER_KEY`, its
`_FILE` variant, or the file `master.key` in the data directory. Keep a copy of
it apart from the backups. Without it saved passwords are lost.
