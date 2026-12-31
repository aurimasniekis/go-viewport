# Keyboard

| Mode | What is sent | Good for |
| ---- | ------------ | -------- |
| By position (default) | which key was pressed; the machine's layout decides the character | shortcuts, games, the same layout on both sides |
| By character | the character your layout makes; shortcuts still by position | different layouts |

Set the **keyboard layout** if the machine should use a certain one, such as
Lithuanian. Windows and xrdp apply it when a session begins.

## Characters the machine has no key for

Input methods, the keyboard of a phone and "type it as keys" send characters.
Windows is expected to take any. xrdp takes only those its own layout has, and it
has no Lithuanian one, so *ą č ę ė į š ų ū ž* do not arrive there. ViewPort says
when that happens. Use the clipboard: it carries every character.

## Shortcuts

Browsers and operating systems keep some keys to themselves. The menu of the
toolbar sends them: Ctrl+Alt+Delete, Alt+Tab, Alt+F4, Ctrl+W, Print Screen, and the
common ones with the Windows key. In full screen, Chromium browsers hand most of
them over; Escape still leaves full screen.

To leave the desktop with the keyboard, press **Ctrl+Alt+Escape** together. The
focus then goes to the toolbar.

On a Mac the Command key is Control on the machine, so ⌘C copies. It can be the
Windows key instead. Option makes characters as on the Mac.

The Pause key cannot be sent.

## Tested

A US layout with shifted characters, shortcuts and Ctrl+C, and about 900
characters typed without a pause of which none was lost, in Chromium, Firefox and
WebKit against xrdp. Lithuanian: the mapping of the keys is tested by itself,
a real session only through the clipboard.
