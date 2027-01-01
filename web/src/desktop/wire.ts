/**
 * The messages of a session's WebSocket: a type and a payload, little-endian.
 * docs/transport.md describes them; internal/rdp and the worker are the other ends.
 */
export const In = { frame: 0x10, cursor: 0x11, video: 0x12, clipText: 0x20, clipFiles: 0x21, audio: 0x30, stats: 0x40, locks: 0x41, session: 0x50, transfers: 0x51, notice: 0x52, echo: 0x5e } as const
export const Out = { input: 0x82, resize: 0x83, ack: 0x84, view: 0x86, decodes: 0x87, sendText: 0x90, ping: 0x9e } as const

export const subprotocol = 'viewport.v1'

/** Codes the server closes the socket with. */
export const Close = { ended: 4000, replaced: 4001, signedOut: 4002, slow: 4003 } as const

export interface Rect {
  x: number
  y: number
  w: number
  h: number
  codec: number // 0 one colour, 1 PNG, 2 JPEG
  data: Uint8Array<ArrayBuffer>
}

export interface Frame {
  id: number
  width: number
  height: number
  refresh: boolean
  rects: Rect[]
}

export function parseFrame(m: DataView<ArrayBuffer>): Frame {
  const frame: Frame = { id: m.getUint32(1, true), width: m.getUint16(5, true), height: m.getUint16(7, true), refresh: m.getUint8(9) !== 0, rects: [] }
  let at = 13
  for (let n = m.getUint16(11, true); n > 0; n--) {
    const size = m.getUint32(at + 9, true)
    frame.rects.push({ x: m.getUint16(at, true), y: m.getUint16(at + 2, true), w: m.getUint16(at + 4, true), h: m.getUint16(at + 6, true), codec: m.getUint8(at + 8), data: new Uint8Array(m.buffer, m.byteOffset + at + 13, size) })
    at += 13 + size
  }
  return frame
}

/** A picture as the machine encoded it, in H.264. Only what lies in the areas is new. */
export interface VideoPicture {
  id: number
  width: number
  height: number
  /** Names the codec of a key picture. The others build on the one before. */
  codec?: string
  areas: { x: number; y: number; w: number; h: number }[]
  data: Uint8Array<ArrayBuffer>
}

export function parseVideo(m: DataView<ArrayBuffer>): VideoPicture {
  const areas: VideoPicture['areas'] = []
  let at = 13
  for (let n = m.getUint16(11, true); n > 0; n--, at += 8) areas.push({ x: m.getUint16(at, true), y: m.getUint16(at + 2, true), w: m.getUint16(at + 4, true), h: m.getUint16(at + 6, true) })
  const name = m.getUint8(10)
  const codec = m.getUint8(9) ? new TextDecoder().decode(new Uint8Array(m.buffer, m.byteOffset + at, name)) : undefined
  return { id: m.getUint32(1, true), width: m.getUint16(5, true), height: m.getUint16(7, true), codec, areas, data: new Uint8Array(m.buffer, m.byteOffset + at + name) }
}

export type Cursor = { kind: 'default' } | { kind: 'hidden' } | { kind: 'bitmap'; x: number; y: number; w: number; h: number; rgba: Uint8ClampedArray<ArrayBuffer> } | { kind: 'move'; x: number; y: number }

export function parseCursor(m: DataView<ArrayBuffer>): Cursor {
  switch (m.getUint8(1)) {
    case 1:
      return { kind: 'hidden' }
    case 2:
      return { kind: 'bitmap', x: m.getUint16(2, true), y: m.getUint16(4, true), w: m.getUint16(6, true), h: m.getUint16(8, true), rgba: new Uint8ClampedArray(m.buffer, m.byteOffset + 10) }
    case 3:
      return { kind: 'move', x: m.getUint16(2, true), y: m.getUint16(4, true) }
    default:
      return { kind: 'default' }
  }
}

export const parseJSON = <T>(m: DataView<ArrayBuffer>): T => JSON.parse(parseText(m)) as T
export const parseText = (m: DataView<ArrayBuffer>): string => new TextDecoder().decode(new Uint8Array(m.buffer, m.byteOffset + 1))

function message(type: number, size: number, fill: (v: DataView) => void = () => {}): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(1 + size)
  b[0] = type
  fill(new DataView(b.buffer, 1))
  return b
}

export const ack = (id: number) => message(Out.ack, 4, (v) => v.setUint32(0, id, true))
export const view = (on: boolean) => message(Out.view, 1, (v) => v.setUint8(0, on ? 1 : 0))
/** Whether the server may pass on H.264. It stands after every view(true). */
export const decodes = (on: boolean) => message(Out.decodes, 1, (v) => v.setUint8(0, on ? 1 : 0))
export const ping = (at: number) => message(Out.ping, 8, (v) => v.setFloat64(0, at, true))
export const resize = (w: number, h: number, scale: number) =>
  message(Out.resize, 8, (v) => {
    v.setUint16(0, w, true)
    v.setUint16(2, h, true)
    v.setUint32(4, scale, true)
  })

export function sendText(text: string): Uint8Array<ArrayBuffer> {
  const body = new TextEncoder().encode(text)
  const b = new Uint8Array(1 + body.length)
  b[0] = Out.sendText
  b.set(body, 1)
  return b
}

/** Input collects events to send together. */
export class InputBatch {
  private bytes: number[] = []

  get empty() {
    return this.bytes.length === 0
  }
  get size() {
    return this.bytes.length
  }
  private u16(v: number) {
    this.bytes.push(v & 0xff, (v >> 8) & 0xff)
  }
  move(x: number, y: number) {
    this.bytes.push(1)
    this.u16(x)
    this.u16(y)
  }
  button(button: number, down: boolean, x: number, y: number) {
    this.bytes.push(2, button, down ? 1 : 0)
    this.u16(x)
    this.u16(y)
  }
  wheel(vertical: boolean, units: number) {
    this.bytes.push(3, vertical ? 1 : 0)
    this.u16(units)
  }
  key(down: boolean, scancode: number) {
    this.bytes.push(4, down ? 1 : 0, scancode >> 8 ? 1 : 0, scancode & 0xff)
  }
  unicode(down: boolean, char: string) {
    const c = char.codePointAt(0) ?? 0
    this.bytes.push(5, down ? 1 : 0)
    this.u16(c)
    this.u16(c >>> 16)
  }
  locks(flags: number) {
    this.bytes.push(6, flags)
  }
  releaseAll() {
    this.bytes.push(7)
  }
  take(): Uint8Array<ArrayBuffer> {
    const b = new Uint8Array([Out.input, ...this.bytes])
    this.bytes = []
    return b
  }
}
