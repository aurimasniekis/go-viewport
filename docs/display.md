# Display

| Size | The remote desktop |
| ---- | ------------------ |
| Dynamic | takes the size of the window and follows it |
| Fixed | keeps a width and height, from 1024 × 768 to 3840 × 2160 or your own |

A change of the window is sent once it rests for a moment. If a server cannot
change its size in a running session, ViewPort connects once more with the new
size. If that does not help either, the desktop keeps its size and is scaled, and
the panel says so. A change of **High-density screens** or **Room on a phone** then
comes with the next connection, and the panel offers to reconnect if the change
matters on this device. It does so only once the machine has refused a new size:
before that, a change of the text size alone may do nothing until the next
connection, without a notice.

**Scaling** decides how a desktop that does not match the window is shown: whole,
in its real size, by width or by height. On top you can zoom and move the picture.

**High-density screens** get a desktop with as many pixels as the screen has, and
the machine is asked for larger text. A server which ignores that wish, such as
xrdp, shows things smaller; turn the option off for such a machine. On a phone,
see also the room below.

**Room on a phone.** Windows cannot be used at the size of a phone. So a phone
gets a desktop with more room than its screen has: 2x at first, or 1x (as the
screen), 1.5x or 3x. The picture is fitted to the screen, and you pinch to zoom
in. This acts only on phones, and only while the size follows the window. A phone
is a device with a finger as its main pointer and a screen whose short side is
below 600 points. Tablets and computers are not affected.

The picture has as many pixels as the screen or as the room asks for, whichever
is more, and the machine is asked for text of the matching size. On a screen of
density 3 at 2x that is the same data as at 1x, with text at 150 % instead of
300 %. Text is never below 100 %. A server which ignores that wish, such as xrdp,
shows things smaller.

**The largest desktop** is limited by the connection's option and by the policy,
3840 × 2160 at first. A desktop that would be larger is made smaller, and the
machine is asked for text that is smaller by the same factor, never below 100 %.
The picture is enlarged to the window again, so text keeps its size on the screen,
unless **Scaling** is Actual size.

The keyboard of a phone does not change the size of the desktop. The picture moves
so that the pointer stays visible.

One desktop is shown in one window. Several monitors are not supported.
