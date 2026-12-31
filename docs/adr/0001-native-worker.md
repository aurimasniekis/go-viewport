# Decision 1: a native worker for each session

Status: accepted.

## The question

IronRDP can run in two places. Where should ViewPort run it?

| | A: native worker | B: WebAssembly in the browser | C: both |
| --- | --- | --- | --- |
| RDP runs in | a process on the server | the browser | either |
| The browser gets | pictures, sound, clipboard text | the RDP connection itself, through an RDCleanPath proxy | either |
| Saved password | stays on the server | has to reach the browser, since CredSSP runs there | depends |
| Clipboard and file rules | the server applies them | only the browser can, the proxy sees encrypted data | depends |
| Closing the tab | the session goes on for a while | the session is lost | depends |
| Server load | decoding and encoding | copying bytes | either |
| Bytes to the browser | pictures encoded again | what RDP sends | either |

## The decision

A. The product promises that a saved password can be used without being
readable, that rules hold on the server, and that a session survives a reload or
a change of network. B cannot keep any of the three. C would mean two
implementations of every feature, one of which breaks those promises.

One process for each session, instead of one for all or a library inside the
server:

- a crash or a hostile server ends one session and nothing else,
- the operating system takes away what the process does not need,
- memory is given back completely at the end,
- the Go server stays a static program without C.

## What it costs

- The server decodes and encodes. Measured numbers: [Performance](../performance.md).
- There is a second program to build, for every platform natively.
- Pictures are encoded a second time. Text and flat colour stay exact; photos
  and video are JPEG and become exact once they rest.

## What could change it

Passing H.264 of the server through to the browser's decoder (WebCodecs) would
save most of the encoding for video. The framing has room for another codec.
