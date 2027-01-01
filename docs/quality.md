# Picture quality

ViewPort sends only what changed. Text and flat colours are sent exactly. Parts
that look like photos are sent as JPEG and, in most presets, once more exactly
when they rest.

| Preset | Photos | Exact when at rest | Frames a second | Adapts |
| ------ | ------ | ------------------ | --------------- | ------ |
| Automatic | 85 | yes | 60 | yes |
| Low bandwidth | 45 | no | 15 | yes |
| Mobile | 60 | yes | 20 | yes |
| Balanced | 75 | yes | 30 | yes |
| High | 90 | yes | 60 | no |
| Maximum | exact | – | 60 | no |
| Custom | your value | yes | your value, 0: no limit | no |

The number is JPEG quality. The policy can limit the frames.

**Adapting** looks at how long a picture takes to be confirmed, compared to the
best time of the line. If it is too long, detail and frames are lowered step by
step, at most four times. They come back one step after five seconds without
trouble, so the picture does not swing between two states.

**H.264 of the machine** is passed on untouched in Automatic, High, Maximum, and in
Custom with 0 or 60 frames. Then the machine decides about detail. Choose Balanced or
a lower preset to have ViewPort encode, for example when the machine sends more than
your line takes. See [Transport](transport.md).

Wallpaper, themes, animations and font smoothing are asked from the machine when
it connects. The panel says which changes work at once and which need to connect
again.
