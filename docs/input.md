# Input

Keys, mouse and touch travel in one ordered stream, together with "release
everything". See [Keyboard](keyboard.md), [Mouse](mouse.md) and [Touch](touch.md).

- Events of the same moment share one message. Of several movements only the last
  one is sent; keys and buttons are never dropped or reordered.
- When the window loses the focus, the line breaks or the session becomes view
  only, everything that is held down is released.
- Input made while the line is broken is thrown away. It is never sent later,
  because by then it could hit something else.
- The server checks every message for its size and form, and for the permission
  `sessions:control`. A view-only session sends nothing to the machine.
- Only input counts as use for the idle limit.
