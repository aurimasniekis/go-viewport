# Touch

| | Touchpad (default) | Direct |
| - | ------------------ | ------ |
| One finger moves | the pointer, as on a laptop | the pointer to the finger |
| Tap | click where the pointer is | click under the finger |
| Tap, then drag | hold the button | – |
| Drag | – | hold the button |

In both:

| Gesture | Does | Can be changed |
| ------- | ---- | -------------- |
| Two-finger tap | right click | yes |
| Two fingers drag | scroll | or move the picture |
| Pinch | zoom | no |
| Three-finger tap | show the keyboard | yes |
| Long press | hold the button to drag | yes |

What gestures do is kept in the browser, since it is about the device. A session
that is view only still zooms and moves the picture.

The idea of the touchpad mode and of configurable gestures comes from
[AVNC](https://github.com/gujjwal00/avnc), a VNC viewer for Android. We looked at
how it behaves. Its code is GPL and none of it is used here.

Touch reaches the machine as mouse input. Gestures of Windows itself, such as
swiping from the edge, do not work.

Tested with the touch events of Chromium as an Android phone. No physical phone or
tablet was used.
