import type { Cursor, Frame, VideoPicture } from './wire'

export type Scaling = 'fit' | 'actual' | 'fit_width' | 'fit_height'

export interface Point {
  x: number
  y: number
}

/** Placement of the desktop in the window: remote = (window - offset) / scale. */
export interface Placement {
  scale: number
  x: number
  y: number
}

/** place finds where the desktop goes. zoom and pan are the user's own, on top of the scaling mode. */
export function place(desktop: { w: number; h: number }, box: { w: number; h: number }, mode: Scaling, density: number, zoom: number, pan: Point): Placement {
  const byWidth = box.w / desktop.w
  const byHeight = box.h / desktop.h
  const base = { fit: Math.min(byWidth, byHeight), fit_width: byWidth, fit_height: byHeight, actual: 1 / density }[mode]
  const scale = base * zoom
  const axis = (size: number, room: number, move: number) => {
    const free = room - size * scale
    return free >= 0 ? free / 2 : Math.min(0, Math.max(free, free / 2 + move))
  }
  return { scale, x: axis(desktop.w, box.w, pan.x), y: axis(desktop.h, box.h, pan.y) }
}

/**
 * Screen draws frames on a canvas. It holds the desktop at its own size; the
 * browser scales the canvas with CSS, which costs nothing when only the zoom changes.
 */
export class Screen {
  mode: Scaling = 'fit'
  zoom = 1
  pan: Point = { x: 0, y: 0 }
  /** Show the pointer in the picture, because a finger has none. */
  softCursor = false
  onChange: () => void = () => {}
  width = 0
  height = 0
  private at: Placement = { scale: 1, x: 0, y: 0 }
  private readonly paint: CanvasRenderingContext2D
  private queue: Promise<unknown> = Promise.resolve()
  private pointer: Point = { x: 0, y: 0 }
  private hotspot: Point = { x: 0, y: 0 }
  private closed = false

  constructor(
    readonly box: HTMLElement,
    readonly canvas: HTMLCanvasElement,
    private readonly cursor: HTMLCanvasElement,
  ) {
    this.paint = canvas.getContext('2d', { alpha: false, desynchronized: true })!
    cursor.hidden = true
  }

  /** Draws a frame after the ones before it. The promise settles when it is on the canvas. */
  draw(f: Frame): Promise<void> {
    // Decoding starts at once and in parallel; only the drawing has to wait its turn.
    const pictures = f.rects.map((r) => (r.codec === 0 ? null : createImageBitmap(new Blob([r.data], { type: r.codec === 1 ? 'image/png' : 'image/jpeg' })).catch(() => null)))
    const turn = this.queue.then(async () => {
      const ready = await Promise.all(pictures)
      if (!this.closed) {
        if (f.width !== this.width || f.height !== this.height) this.resize(f.width, f.height)
        f.rects.forEach((r, i) => {
          const picture = ready[i]
          if (picture) this.paint.drawImage(picture, r.x, r.y)
          else if (r.codec === 0) {
            this.paint.fillStyle = `rgb(${r.data[0]} ${r.data[1]} ${r.data[2]})`
            this.paint.fillRect(r.x, r.y, r.w, r.h)
          }
        })
      }
      for (const p of ready) p?.close()
    })
    this.queue = turn
    return turn
  }

  /** Draws the new areas of a video picture after everything before it. */
  drawVideo(p: VideoPicture, decoded: Promise<VideoFrame | null>): Promise<void> {
    const turn = this.queue.then(async () => {
      const picture = await decoded
      if (!picture) return
      if (!this.closed) {
        if (p.width !== this.width || p.height !== this.height) this.resize(p.width, p.height)
        this.paint.save()
        this.paint.beginPath()
        for (const a of p.areas) this.paint.rect(a.x, a.y, a.w, a.h)
        this.paint.clip()
        const size = picture.visibleRect ?? { width: picture.displayWidth, height: picture.displayHeight }
        this.paint.drawImage(picture, 0, 0, size.width, size.height)
        this.paint.restore()
      }
      picture.close()
    })
    this.queue = turn
    return turn
  }

  /** Leaves nothing of the desktop on the page. */
  clear() {
    this.queue = this.queue.then(() => {
      this.canvas.width = this.canvas.height = this.width = this.height = 0
      this.cursor.hidden = true
    })
  }

  private resize(w: number, h: number) {
    // Changing the size clears a canvas; keep the old picture until the new one is complete.
    const old = this.width ? new OffscreenCanvas(this.width, this.height) : undefined
    old?.getContext('2d')?.drawImage(this.canvas, 0, 0)
    this.canvas.width = this.width = w
    this.canvas.height = this.height = h
    if (old) this.paint.drawImage(old, 0, 0)
    this.layout()
  }

  layout() {
    if (!this.width) return
    const density = window.devicePixelRatio || 1
    this.at = place({ w: this.width, h: this.height }, { w: this.box.clientWidth, h: this.box.clientHeight }, this.mode, density, this.zoom, this.pan)
    // Remember the movement that is possible, not all that was asked for.
    const free = { x: this.box.clientWidth - this.width * this.at.scale, y: this.box.clientHeight - this.height * this.at.scale }
    this.pan = { x: free.x < 0 ? this.at.x - free.x / 2 : 0, y: free.y < 0 ? this.at.y - free.y / 2 : 0 }
    const s = this.canvas.style
    s.width = `${this.width * this.at.scale}px`
    s.height = `${this.height * this.at.scale}px`
    s.transform = `translate(${this.at.x}px, ${this.at.y}px)`
    // Every remote pixel on a whole number of screen pixels stays sharp.
    s.imageRendering = Number.isInteger(+(this.at.scale * density).toFixed(3)) ? 'pixelated' : 'auto'
    this.placeCursor()
    this.onChange()
  }

  get placement(): Placement {
    return this.at
  }

  /** The remote pixel under a point of the page. */
  toRemote(clientX: number, clientY: number): Point {
    const b = this.box.getBoundingClientRect()
    return this.clamp({ x: (clientX - b.left - this.at.x) / this.at.scale, y: (clientY - b.top - this.at.y) / this.at.scale })
  }

  clamp(p: Point): Point {
    return { x: Math.round(Math.min(Math.max(p.x, 0), Math.max(this.width - 1, 0))), y: Math.round(Math.min(Math.max(p.y, 0), Math.max(this.height - 1, 0))) }
  }

  /** Changes the zoom around a point of the page. */
  zoomBy(factor: number, clientX: number, clientY: number) {
    const zoom = Math.min(Math.max(this.zoom * factor, 1), 8)
    const b = this.box.getBoundingClientRect()
    const from = { x: clientX - b.left, y: clientY - b.top }
    const real = zoom / this.zoom
    const size = { w: this.width * this.at.scale * real, h: this.height * this.at.scale * real }
    this.pan = { x: from.x - (from.x - this.at.x) * real - (b.width - size.w) / 2, y: from.y - (from.y - this.at.y) * real - (b.height - size.h) / 2 }
    this.zoom = zoom
    this.layout()
  }

  panBy(dx: number, dy: number) {
    this.pan = { x: this.pan.x + dx, y: this.pan.y + dy }
    this.layout()
  }

  resetZoom() {
    this.zoom = 1
    this.pan = { x: 0, y: 0 }
    this.layout()
  }

  setCursor(c: Cursor) {
    if (c.kind === 'move') {
      this.movePointer(c)
      return
    }
    if (c.kind === 'bitmap' && c.w && c.h) {
      this.cursor.width = c.w
      this.cursor.height = c.h
      this.cursor.getContext('2d')?.putImageData(new ImageData(c.rgba, c.w, c.h), 0, 0)
      this.hotspot = c
      this.cursor.dataset.shape = 'bitmap'
      // Browsers refuse cursors above 128 pixels, and Chromium those above 32 near the edge of the page.
      this.box.style.cursor = c.w <= 128 && c.h <= 128 ? `url(${this.cursor.toDataURL()}) ${c.x} ${c.y}, default` : 'default'
    } else {
      this.cursor.dataset.shape = c.kind
      this.box.style.cursor = c.kind === 'hidden' ? 'none' : 'default'
      if (c.kind === 'default') this.drawArrow()
    }
    this.placeCursor()
  }

  movePointer(p: Point) {
    this.pointer = this.clamp(p)
    this.placeCursor()
  }

  get pointerAt(): Point {
    return this.pointer
  }

  /** Moves the picture so that the pointer stays in sight, when it is larger than the window. */
  follow() {
    const margin = 40
    const x = this.at.x + this.pointer.x * this.at.scale
    const y = this.at.y + this.pointer.y * this.at.scale
    const dx = x < margin ? margin - x : x > this.box.clientWidth - margin ? this.box.clientWidth - margin - x : 0
    const dy = y < margin ? margin - y : y > this.box.clientHeight - margin ? this.box.clientHeight - margin - y : 0
    if (dx || dy) this.panBy(dx, dy)
  }

  private drawArrow() {
    this.cursor.width = 14
    this.cursor.height = 20
    this.hotspot = { x: 1, y: 1 }
    const c = this.cursor.getContext('2d')!
    c.beginPath()
    for (const [x, y] of [[1, 1], [1, 16], [5, 12], [8, 18], [10, 17], [7.5, 11.5], [12.5, 11.5]] as const) c.lineTo(x, y)
    c.closePath()
    c.fillStyle = 'white'
    c.strokeStyle = 'black'
    c.fill()
    c.stroke()
  }

  private placeCursor() {
    this.cursor.hidden = !this.softCursor || this.cursor.dataset.shape === 'hidden' || !this.width
    if (this.cursor.hidden) return
    if (!this.cursor.dataset.shape) this.drawArrow()
    this.cursor.style.transform = `translate(${this.at.x + this.pointer.x * this.at.scale - this.hotspot.x}px, ${this.at.y + this.pointer.y * this.at.scale - this.hotspot.y}px)`
  }

  close() {
    this.closed = true
  }
}
