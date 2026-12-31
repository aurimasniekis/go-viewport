# Clipboard

Text goes both ways, with every character, emoji and several lines.

- **To the machine**: press the paste shortcut in the desktop. ViewPort puts your
  text on the clipboard there and then presses the keys.
- **From the machine**: what you copy there is put on your clipboard where the
  browser allows it, and always shown in the clipboard panel with a button.

| Browser | Copied there, arrives here by itself |
| ------- | ------------------------------------ |
| Chrome, Edge | yes, after the browser asked you once |
| Firefox, Safari | after a click or key in the page; otherwise the button |

Browsers allow this only over HTTPS or on localhost.

**Type it as keys** in the panel writes a text key by key, for a sign-in screen
or a console without a clipboard. The speed can be changed, it can be stopped, and
it takes at most 10,000 characters.

## Limits

- Text up to 4 MiB (Settings → Sessions). More is refused, not cut.
- Pictures and formatted text are not carried over.
- The connection and the policy decide which directions are open. The server
  enforces it.
- ViewPort keeps no clipboard text. It is not in logs, the audit log, events or
  the tools for assistants.
