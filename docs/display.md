# Display

| Size | The remote desktop |
| ---- | ------------------ |
| Dynamic | takes the size of the window and follows it |
| Fixed | keeps a width and height, from 1024 × 768 to 3840 × 2160 or your own |

A change of the window is sent once it rests for a moment. If a server cannot
change its size in a running session, ViewPort connects once more with the new
size. If that does not help either, the desktop keeps its size and is scaled, and
the panel says so.

**Scaling** decides how a desktop that does not match the window is shown: whole,
in its real size, by width or by height. On top you can zoom and move the picture.

**High-density screens** get a desktop with as many pixels as the screen has, and
the machine is asked for larger text. xrdp ignores that wish, so things look small
there; turn the option off for such a machine.

**The largest desktop** is limited by the connection's option and by the policy,
3840 × 2160 at first.

The keyboard of a phone does not change the size of the desktop. The picture moves
so that the pointer stays visible.

One desktop is shown in one window. Several monitors are not supported.
