# Transport

There are two hops: the browser and the server speak over a WebSocket, the
server and the worker over the worker's standard input and output. Both carry the
same binary messages, so the server passes pictures on without looking inside.

```text
browser ◀── WebSocket ──▶ server ◀── pipes ──▶ worker ◀── TCP ──▶ machine
         one message each          length + message
```

## Attaching

1. `POST /api/v1/sessions/{id}/attach` with the session cookie and the CSRF
   token returns a ticket. It is good for this session and this sign-in, once,
   for 30 seconds.
2. The browser opens `/api/v1/sessions/{id}/ws` with the subprotocols
   `viewport.v1` and `ticket.<ticket>`. A header is used because URLs end up in
   logs.
3. The server checks the `Origin` header, the cookie and the ticket. Another
   browser that was attached is told that it was replaced.

Nothing a browser can send names a machine. The address is fixed when the
session is made.

## Messages

A message is one byte that says its kind and then its data. Numbers are
little-endian. Pictures, sound and files are bytes, not text.

| Kind | From | What |
| ---- | ---- | ---- |
| `02` `03` | worker | state, error |
| `10` | worker | changed rectangles |
| `11` | worker | pointer shape |
| `12` | worker | a picture in H.264, as the machine sent it, and which areas of it are new |
| `20` `21` | worker | clipboard text, offered files |
| `22` `23` | worker | a piece of a file, a wish for one. The server keeps these. |
| `30` | worker | sound, PCM |
| `40` `41` | worker | statistics, lock keys |
| `50` `51` `52` | server | the session, its transfers, a warning before it ends |
| `5e` | server | answer to `9e` |
| `82` | browser | input |
| `83` `84` `85` `86` | browser | size, confirmed picture, quality, visible or not |
| `87` | browser | whether it decodes H.264. Said again after each `86` with visible. |
| `90` | browser | clipboard text |
| `9e` | browser | ping, for the delay on the overlay |

`internal/rdp/proto.go`, `native/viewport-worker/src/proto.rs` and
`web/src/desktop/wire.ts` define them; a change goes into all three. The worker
says its protocol version first, and the server refuses another one.

Uploads and downloads are HTTP requests, not messages, so a large file does not
stand in front of a key press.

## Order and pressure

- Control messages go first, then pictures, then sound.
- The worker encodes a picture only while the browser confirms the ones before.
  A slow line gets fewer pictures, each up to date, and never a queue of old ones.
- Sound that is late is dropped.
- Each queue has a limit. A browser that stops reading is cut off with code
  4003 and may come back; the session goes on.

## H.264 that is passed on

A machine that sends its desktop as H.264 (AVC420) has done the work already. When
the browser can decode it, the worker passes the pictures on and encodes nothing.

- The browser proves it first with a small picture that is part of the page: it has
  to come back at once and in the right colours. There is a decoder only over HTTPS
  or on localhost.
- It begins with a key picture. Only the preset without a lower limit of frames
  passes H.264 on: automatic, high, maximum, or custom with 0 or 60.
- Tiles and pictures share one order. The worker remembers which pixels the browser
  has as video and never sends its own, older ones on top.
- The worker keeps the pictures since the last key picture. A browser that comes
  back gets them again. If nobody can use them, the worker decodes them then.
- The machine gets its confirmation when the browser has drawn, so it waits for a
  slow line. If a picture takes over two seconds, the worker goes back to tiles and
  tries again later.
- The head of the stream is written anew: RDP defines the colours and the order of
  the pictures, and a browser only reads the stream.

`src/pipeline.rs`, `src/mask.rs` and `src/sps.rs` in the worker, and
`web/src/desktop/video.ts`, do this.

## Life signs

The server pings every 25 seconds and gives up after 15 without an answer. This
keeps proxies from closing a quiet connection. Life signs do not count as use of
the session, so the idle limit still works.

| Close code | Meaning | What the browser does |
| ---------- | ------- | --------------------- |
| 4000 | the session is over | says why |
| 4001 | another window took it | offers to take it back |
| 4002 | the sign-in ended | wipes the picture |
| 4003 | the browser was too slow | attaches again |
| other | the line broke | attaches again, waiting longer each time |
