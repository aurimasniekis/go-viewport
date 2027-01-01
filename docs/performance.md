# Performance

Measured on one computer (Apple M1 Max, macOS), with server, browser (Chromium)
and test machine (xrdp in a container) on it. The network is made by a proxy that
delays and slows the line between browser and server. `make measure` prints the
numbers for yours.

## From a key to the picture

The time from the key event in the page until the changed picture is on the
canvas, in 60 key presses in a terminal.

| Line | Median | 95 % |
| ---- | ------ | ---- |
| none, local | 13–18 ms | 18–39 ms |
| 20 ms there and back, 50 Mbit/s | 36 ms | 44–52 ms |
| 80 ms, 10 Mbit/s | 99 ms | 111 ms |
| 80 ms, 2 Mbit/s | 112 ms | 132 ms |

So ViewPort, xrdp and the terminal add about 15 to 20 ms to the network. The time
until the screen of your computer lights up is not in it.

## Moving pictures

An animation of 800 × 600 with 25 photos a second, which is hard to compress, in
the automatic quality.

| Line | Updates a second | Used | Age of a picture | Lowered |
| ---- | ---------------- | ---- | ---------------- | ------- |
| none, local | 51–57 | 24–35 Mbit/s | 2 ms | no |
| 20 ms, 50 Mbit/s | 46–53 | 24 Mbit/s | 39 ms | no |
| 80 ms, 10 Mbit/s | 12 | 6 Mbit/s | 134 ms | 4 steps |
| 80 ms, 2 Mbit/s | 4 | 2 Mbit/s | 503 ms | 4 steps |

The server sends one photo in several updates, so 25 photos can be more than 25
updates. On a slow line video becomes a slide show, but it stays close to the
present.

## Encoding

One whole desktop that changed completely; usually only parts do.

| Desktop | Text | Photo |
| ------- | ---- | ----- |
| 1920 × 1080 | 2.0 ms, 464 KiB | 4.1 ms, 115 KiB |
| 2560 × 1440 | 2.5 ms, 822 KiB | 5.2 ms, 200 KiB |
| 3840 × 2160 | 6.5 ms, 1984 KiB | 11.6 ms, 454 KiB |

It uses several cores. On a small server expect several times as long.

### Desktops that arrive as H.264

ViewPort decodes H.264 on the processor; it needs no graphics hardware. Time for one
picture in which everything scrolls, in a Linux container on an Apple M1 Max. The
cores of a small virtual server are often half as fast.

| Desktop | 2 cores | 1 core |
| ------- | ------- | ------ |
| 1290 × 2232 (a phone) | 13 ms | 18 ms |
| 4112 × 2658 (a Mac with HiDPI) | 37 ms | 51 ms |

Such a picture of 4112 × 2658 has about 1.1 MB on its way to the browser, so the
line is the limit before the processor is.

### H.264 that is passed on

With HTTPS, ViewPort can pass H.264 of the machine on to the browser. Text that
scrolls through a terminal for about 14 seconds on a desktop of 1280 × 800, from
FreeRDP's server to Chrome:

| | Encoded by ViewPort | Passed on |
| - | ------------------- | --------- |
| Processor time of the worker | 5.3 s | 0.2 s |
| Sent to the browser | 52–113 MiB | 13 MiB |

Chrome decoded single pictures of 4112 × 2658 in 4 ms on an Apple M1 Max.

## Not measured

Many sessions at once, the memory of a long session, Windows, and phones on a
real mobile network.
