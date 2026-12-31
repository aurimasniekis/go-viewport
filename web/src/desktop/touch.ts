import type { Point } from './screen'

export type GestureAction = 'right_click' | 'middle_click' | 'drag' | 'keyboard' | 'toolbar' | 'none'

/** What gestures do. Kept in the browser: it is about the device, not the connection. */
export interface Gestures {
  longPress: GestureAction
  twoFingerTap: GestureAction
  threeFingerTap: GestureAction
  twoFingerDrag: 'scroll' | 'pan'
}

export const defaultGestures: Gestures = { longPress: 'drag', twoFingerTap: 'right_click', threeFingerTap: 'keyboard', twoFingerDrag: 'scroll' }

/** What the gestures act on. Points are those of the page. */
export interface TouchSink {
  /** Direct mode: the pointer goes where the finger is. */
  moveTo: (p: Point) => void
  /** Touchpad mode: the pointer moves by as much. */
  moveBy: (dx: number, dy: number) => void
  button: (button: number, down: boolean) => void
  scroll: (dx: number, dy: number) => void
  zoom: (factor: number, at: Point) => void
  pan: (dx: number, dy: number) => void
  action: (a: 'keyboard' | 'toolbar') => void
  /** Something was recognised that cannot be seen, such as a long press. */
  feel: () => void
}

const slop = 8 // pixels a resting finger may move
const tapTime = 250
const againTime = 300
const longTime = 500

/** Touch recognises gestures. It has no idea of the DOM, so it can be tested. */
export class Touch {
  mode: 'touchpad' | 'direct' = 'touchpad'
  viewOnly = false
  gestures: Gestures = defaultGestures
  private readonly fingers = new Map<number, { start: Point; at: Point }>()
  private most = 0 // fingers of this gesture
  private began = 0
  private moved = false
  private held: number | undefined // the button that is down
  private lastTap = 0
  private again = false // the second touch of a double tap
  private pinch: { distance: number; middle: Point; kind?: 'zoom' | 'drag' } | undefined
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly sink: TouchSink) {}

  down(id: number, p: Point, now: number) {
    this.fingers.set(id, { start: p, at: p })
    this.most = Math.max(this.most, this.fingers.size)
    if (this.fingers.size === 1) {
      this.began = now
      this.moved = false
      this.again = now - this.lastTap < againTime
      if (this.mode === 'direct' && !this.viewOnly) this.sink.moveTo(p)
      this.timer = setTimeout(() => this.long(), longTime)
      return
    }
    clearTimeout(this.timer)
    if (this.held !== undefined) this.letGo()
    this.pinch = this.fingers.size === 2 ? this.measure() : undefined
  }

  move(id: number, p: Point) {
    const f = this.fingers.get(id)
    if (!f) return
    const dx = p.x - f.at.x
    const dy = p.y - f.at.y
    if (!this.moved && this.held === undefined && Math.hypot(p.x - f.start.x, p.y - f.start.y) < slop) return
    f.at = p
    if (!this.moved) {
      this.moved = true
      clearTimeout(this.timer)
      // A tap and then a drag, or any drag of the direct mode, holds the button.
      if (this.most === 1 && this.held === undefined && !this.viewOnly && (this.mode === 'direct' || this.again)) this.hold(0, f.start)
    }
    if (this.fingers.size === 1 && this.most === 1) {
      if (this.viewOnly) this.sink.pan(dx, dy)
      else if (this.mode === 'direct') this.sink.moveTo(p)
      else this.sink.moveBy(dx, dy)
    } else if (this.fingers.size === 2 && this.pinch) this.two()
  }

  up(id: number, now: number) {
    if (!this.fingers.delete(id)) return
    clearTimeout(this.timer)
    this.pinch = undefined
    if (this.fingers.size) return
    const tap = !this.moved && this.held === undefined && now - this.began < tapTime + (this.most > 1 ? 150 : 0)
    if (this.held !== undefined) this.letGo()
    else if (tap && !this.viewOnly) {
      if (this.most === 1) {
        this.click(0)
        this.lastTap = now
      } else if (this.most === 2) this.act(this.gestures.twoFingerTap)
      else if (this.most === 3) this.act(this.gestures.threeFingerTap)
    }
    this.most = 0
  }

  /** The browser took the touch away, or the page lost the focus. */
  cancel() {
    clearTimeout(this.timer)
    if (this.held !== undefined) this.letGo()
    this.fingers.clear()
    this.most = 0
    this.pinch = undefined
  }

  private long() {
    if (this.moved || this.fingers.size !== 1 || this.viewOnly) return
    this.sink.feel()
    if (this.gestures.longPress === 'drag') this.hold(0)
    else {
      this.act(this.gestures.longPress)
      this.moved = true // so that the end of it is no tap
    }
  }

  private act(a: GestureAction) {
    if (a === 'right_click') this.click(2)
    else if (a === 'middle_click') this.click(1)
    else if (a === 'keyboard' || a === 'toolbar') this.sink.action(a)
  }

  private click(button: number) {
    this.sink.button(button, true)
    this.sink.button(button, false)
  }

  private hold(button: number, at?: Point) {
    if (at && this.mode === 'direct') this.sink.moveTo(at)
    this.held = button
    this.sink.button(button, true)
  }

  private letGo() {
    this.sink.button(this.held!, false)
    this.held = undefined
  }

  private measure() {
    const [a, b] = [...this.fingers.values()].map((f) => f.at) as [Point, Point]
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
  }

  private two() {
    const old = this.pinch!
    const now = this.measure()
    const dx = now.middle.x - old.middle.x
    const dy = now.middle.y - old.middle.y
    if (!old.kind) {
      // Decide once, so that scrolling does not zoom a little as well.
      if (Math.abs(now.distance - old.distance) > 24) old.kind = 'zoom'
      else if (Math.hypot(dx, dy) > slop) old.kind = 'drag'
      else return
      this.pinch = { ...now, kind: old.kind }
      return
    }
    this.pinch = { ...now, kind: old.kind }
    if (old.kind === 'zoom') {
      this.sink.zoom(now.distance / Math.max(old.distance, 1), now.middle)
      this.sink.pan(dx, dy)
    } else if (this.viewOnly || this.gestures.twoFingerDrag === 'pan') this.sink.pan(dx, dy)
    else this.sink.scroll(dx, dy)
  }
}
