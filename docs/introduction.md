# What is ViewPort?

ViewPort opens remote desktops in the browser. It speaks RDP to your machines and
shows them on any screen with a browser, also on a phone. Nothing has to be
installed on the device, and the machines need no address on the internet.

It runs on your own server: one service, one data directory and one SQLite file.

<Shot name="desktop" alt="A remote desktop in the browser with files, a text and a terminal, and the toolbar above it" caption="A remote desktop. The toolbar can be moved, collapsed and pinned." />

## How it works

1. **Collect.** Connections are in a [library](connections.md) with folders, tags and
   favorites. `.rdp` files can be imported.
2. **Share.** A connection can be for you or for others. With a shared
   [credential](credentials.md) people sign in to a machine without seeing its
   password.
3. **Connect.** The server checks [the rules](network-policies.md) and the
   [certificate](certificates.md), then opens the desktop in a process of its own.
   [IronRDP](ironrdp.md) speaks the protocol.
4. **Work.** [Keyboard](keyboard.md), [mouse](mouse.md), [touch](touch.md),
   [clipboard](clipboard.md), [files](file-transfer.md) and [sound](audio.md).
5. **Come back.** After a reload or a broken line the desktop
   [is still there](session-lifecycle.md).

## What it is for

- Reaching the machines at home or at work from any device.
- Giving a team access to machines, with roles, an audit log and a policy.
- Machines behind a VPN or in a private network, with one address that is open to
  the internet.

## What it is not

- Not for VNC or SSH. ViewPort speaks RDP only.
- Not a meeting tool. One person controls a session.
- Not a Remote Desktop Gateway for other RDP clients. The browser is the client.

Next: [try it](getting-started.md), or a [tour](tour.md) in pictures.
