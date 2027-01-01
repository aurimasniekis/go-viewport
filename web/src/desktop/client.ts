import type { Schemas } from '@/api'
import { Keyboard, type Modifier } from './keys'
import { Screen, type Point, type Scaling } from './screen'
import { Sound, type SoundReport } from './sound'
import { defaultGestures, Touch, type Gestures } from './touch'
import { Video } from './video'
import { desktopSize, sameDesktop } from './size'
import { ack, Close, decodes, In, InputBatch, parseCursor, parseFrame, parseJSON, parseText, parseVideo, ping, resize, sendText, subprotocol, view } from './wire'

export type Session = Schemas['SessionsView']
export type Transfer = Schemas['SessionsTransfer']
export type Options = Required<Schemas['Options']>

export interface RemoteFiles {
  id: number
  files: { index: number; name: string; path: string; size: number | null; folder: boolean }[]
}

export interface Statistics {
  fps?: number
  bytes_per_second?: number
  encode_ms?: number
  frame_ms?: number
  saving?: number
  inflight?: number
  /** Whether H.264 of the machine is passed on, also while nothing moves. */
  passing?: boolean
  rdp_rtt_ms?: number
  rdp_kbps?: number
  /** null when the connection plays no sound in the browser. */
  sound?: SoundReport | null
}

/** link is the line between browser and server; session.state is the one to the remote machine. */
export interface State {
  link: 'connecting' | 'open' | 'waiting' | 'closed'
  /** Why the line is closed for good. */
  closed?: 'ended' | 'replaced' | 'signed_out' | 'gone'
  attempt: number
  session?: Session
  transfers: Transfer[]
  notice?: { kind: string; seconds: number }
  remoteText?: string
  /** The browser did not let the page write the text to its clipboard yet. */
  remoteTextWaits: boolean
  remoteFiles?: RemoteFiles
  locks: number
  sticky: ReadonlyMap<Modifier, 'once' | 'locked'>
  soundBlocked: boolean
  focused: boolean
  keyboard: boolean
  typing?: { done: number; total: number }
  /** Whether a picture was drawn since the session connected. */
  picture: boolean
}

/** What is measured. It changes too often for State. */
export interface Measured {
  remote: Statistics
  rtt: number | undefined
  drawn: number
  /** Bytes from the server, of every kind. */
  received: number
  drawMs: number
}

export interface Hooks {
  /** The remote machine has no key for a character. */
  onMissing?: (char: string) => void
  /** Asks the server for a ticket. A 404 or 410 means that the session is gone. */
  ticket: (signal: AbortSignal) => Promise<string>
  onFiles?: (files: File[]) => void
  onToolbar?: () => void
  /** Somebody asked for the interface, with the keys that always work. */
  onLeave?: () => void
}

export interface Local {
  gestures: Gestures
  volume: number
  muted: boolean
  touchControls: boolean
}

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const filler = '        ' // something for the screen keyboard's Backspace to delete

/**
 * DesktopClient shows one session: it owns the socket, the canvas and the
 * input. It is no React component on purpose, so that rendering the interface
 * never delays a frame or a key.
 */
export class DesktopClient {
  readonly screen: Screen
  readonly keyboard: Keyboard
  readonly sound = new Sound()
  private readonly video = new Video()
  readonly touch: Touch
  readonly measured: Measured = { remote: {}, rtt: undefined, drawn: 0, received: 0, drawMs: 0 }
  private state: State = { link: 'connecting', attempt: 0, transfers: [], remoteTextWaits: false, locks: 0, sticky: new Map(), soundBlocked: false, focused: false, keyboard: false, picture: false }
  private readonly listeners = new Set<() => void>()
  private readonly life = new AbortController()
  private readonly input = new InputBatch()
  private readonly resizing: ResizeObserver
  private socket: WebSocket | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private flushing = false
  private wheelRest: Point = { x: 0, y: 0 }
  private resizeTimer: ReturnType<typeof setTimeout> | undefined
  private lastSize = ''
  private typed = filler
  private pasting: { text?: string; timer: ReturnType<typeof setTimeout> } | undefined
  private typing: AbortController | undefined
  private lastSent: string | undefined
  /** While true the desktop keeps its size, such as when the screen keyboard is open. */
  holdSize = false

  constructor(
    private readonly box: HTMLElement,
    canvas: HTMLCanvasElement,
    cursor: HTMLCanvasElement,
    private readonly field: HTMLTextAreaElement,
    private readonly hooks: Hooks,
  ) {
    this.screen = new Screen(box, canvas, cursor)
    this.video.onChange = (works) => this.send(decodes(works))
    this.keyboard = new Keyboard({
      key: (down, code) => this.put((b) => b.key(down, code), true),
      unicode: (down, char) => this.put((b) => b.unicode(down, char), true),
      locks: (flags) => this.put((b) => b.locks(flags), true),
      missing: (char) => this.hooks.onMissing?.(char),
    })
    this.keyboard.onSticky = () => this.set({ sticky: new Map(this.keyboard.sticky) })
    this.sound.onBlocked = (soundBlocked) => this.set({ soundBlocked })
    this.touch = new Touch({
      moveTo: (p) => this.point(this.screen.toRemote(p.x, p.y)),
      moveBy: (dx, dy) => this.pointBy(dx, dy),
      button: (button, down) => this.button(button, down),
      scroll: (dx, dy) => this.wheel(-dx * 2, dy * 2),
      zoom: (f, at) => this.screen.zoomBy(f, at.x, at.y),
      pan: (dx, dy) => this.screen.panBy(dx, dy),
      action: (a) => (a === 'keyboard' ? this.showKeyboard(!this.state.keyboard) : this.hooks.onToolbar?.()),
      feel: () => void navigator.vibrate?.(15),
    })
    this.resizing = new ResizeObserver(() => {
      this.screen.layout()
      this.sizeChanged()
    })
    this.resizing.observe(box)
    this.listen()
    const beat = setInterval(() => this.send(ping(performance.now())), 2000)
    this.life.signal.addEventListener('abort', () => clearInterval(beat))
    void this.open()
  }

  // ---- State for the interface -----------------------------------------------

  readonly subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  readonly snapshot = () => this.state

  private set(patch: Partial<State>) {
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) l()
  }

  private get options(): Options | undefined {
    return this.state.session?.options?.options as Options | undefined
  }

  get viewOnly() {
    return this.options?.view_only ?? false
  }

  configure(local: Local) {
    this.touch.gestures = local.gestures ?? defaultGestures
    this.sound.setVolume(local.muted ? 0 : local.volume)
    this.screen.softCursor = local.touchControls
    this.screen.layout()
  }

  // ---- The line to the server -------------------------------------------------

  private async open() {
    clearTimeout(this.retry)
    this.set({ link: this.state.attempt ? 'waiting' : 'connecting' })
    let ticket: string
    try {
      ticket = await this.hooks.ticket(this.life.signal)
    } catch (e) {
      if (this.life.signal.aborted) return
      const status = (e as { status?: number }).status
      if (status === 401) this.finish('signed_out')
      else if (status === 404 || status === 409 || status === 410 || status === 403) this.finish('gone')
      else this.again()
      return
    }
    if (this.life.signal.aborted) return
    const id = this.box.dataset.session!
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/sessions/${encodeURIComponent(id)}/ws`, [subprotocol, `ticket.${ticket}`])
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    socket.onopen = () => {
      this.lastSize = ''
      this.set({ link: 'open', attempt: 0 })
      this.keyboard.reset()
      this.input.take()
      this.sizeNow()
      this.send(ping(performance.now()))
      this.visibility()
    }
    socket.onmessage = (e: MessageEvent<ArrayBuffer>) => this.receive(new DataView(e.data))
    socket.onclose = (e) => {
      if (this.socket !== socket) return
      this.socket = undefined
      this.release()
      this.sound.clear()
      if (e.code === Close.ended) this.finish('ended')
      else if (e.code === Close.replaced) this.finish('replaced')
      else if (e.code === Close.signedOut) this.finish('signed_out')
      else this.again()
    }
  }

  private finish(closed: State['closed']) {
    // Who signed out, or gave the desktop to another window, does not leave it on this screen.
    this.screen.clear()
    this.set({ link: 'closed', closed, picture: false, remoteText: undefined, remoteFiles: undefined })
  }

  private again() {
    if (this.life.signal.aborted) return
    const attempt = this.state.attempt + 1
    this.set({ link: 'waiting', attempt })
    const wait = Math.min(1000 * 2 ** (attempt - 1), 15000) * (0.8 + Math.random() * 0.4)
    this.retry = setTimeout(() => void this.open(), attempt === 1 ? 200 : wait)
  }

  /** Attaches now: after a wait, or when another window had taken the session. */
  attach() {
    this.set({ attempt: 0, closed: undefined })
    void this.open()
  }

  private send(m: Uint8Array<ArrayBuffer>) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(m)
  }

  private drawn(id: number, done: Promise<void>) {
    const begin = performance.now()
    void done.then(() => {
      // Only now may the server send more: a slow device gets fewer frames, not older ones.
      this.send(ack(id))
      this.measured.drawn++
      this.measured.drawMs += (performance.now() - begin - this.measured.drawMs) * 0.1
      if (!this.state.picture) this.set({ picture: true })
    })
  }

  private receive(m: DataView<ArrayBuffer>) {
    this.measured.received += m.byteLength
    switch (m.getUint8(0)) {
      case In.frame: {
        const f = parseFrame(m)
        this.drawn(f.id, this.screen.draw(f))
        break
      }
      case In.video: {
        const p = parseVideo(m)
        this.drawn(p.id, this.screen.drawVideo(p, this.video.decode(p)))
        break
      }
      case In.cursor:
        this.screen.setCursor(parseCursor(m))
        break
      case In.session:
        this.sessionChanged(parseJSON<Session>(m))
        break
      case In.transfers:
        this.set({ transfers: parseJSON<Transfer[] | null>(m) ?? [] })
        break
      case In.notice:
        this.set({ notice: parseJSON(m) })
        break
      case In.clipText:
        this.lastSent = undefined
        this.set({ remoteText: parseText(m), remoteFiles: undefined })
        void this.writeClipboard()
        break
      case In.clipFiles:
        this.set({ remoteFiles: parseJSON<RemoteFiles>(m) })
        break
      case In.audio:
        this.sound.play(m)
        break
      case In.stats:
        // The picture and the line to the machine are told apart from each other.
        this.measured.remote = { ...this.measured.remote, ...parseJSON<Statistics>(m) }
        break
      case In.locks:
        this.set({ locks: m.getUint8(1) })
        break
      case In.echo:
        this.measured.rtt = performance.now() - m.getFloat64(1, true)
        break
    }
  }

  private sessionChanged(session: Session) {
    const before = this.state.session
    this.set({ session, picture: this.state.picture && (session.state === 'connected' || session.state === 'reconnecting'), notice: before?.version === session.version ? this.state.notice : undefined })
    const o = this.options
    if (!o) return
    this.keyboard.options = { mode: o.keyboard_mode, command: o.command_key, mac, keysOnly: session.keys_only, layout: o.keyboard_layout }
    this.touch.mode = o.touch_mode
    this.touch.viewOnly = o.view_only
    if (session.state !== 'connected' || (o.view_only && !before?.options?.options.view_only)) this.release()
    const old = before?.options?.options
    if (this.screen.mode !== o.scaling) {
      this.screen.mode = o.scaling
      this.screen.resetZoom()
    }
    if (!old || old.hidpi !== o.hidpi || old.phone_room !== o.phone_room || old.display_mode !== o.display_mode || (session.state === 'connected' && before?.state !== 'connected')) {
      this.lastSize = ''
      this.sizeNow()
    }
  }

  setScaling(mode: Scaling) {
    this.screen.mode = mode
    this.screen.resetZoom()
  }

  // ---- Size --------------------------------------------------------------------

  /** The size the window has room for, in pixels of the remote desktop. */
  windowSize() {
    return desktopSize(this.box.clientWidth, this.box.clientHeight, this.options ?? {})
  }

  /** Whether a change from these options to those needs no other desktop here. */
  sameDesktop(name: string, before: Partial<Options>, after: Partial<Options>) {
    return sameDesktop(name, this.box.clientWidth, this.box.clientHeight, before, after)
  }

  private sizeChanged() {
    clearTimeout(this.resizeTimer)
    // Every step of a window that is being dragged would redraw the remote desktop.
    this.resizeTimer = setTimeout(() => this.sizeNow(), 250)
  }

  private sizeNow() {
    // A size sent before the options are here would be wrong, and changed at once.
    if (!this.options) return
    const s = this.windowSize()
    const key = JSON.stringify(s)
    if (this.holdSize || !s.width || !s.height || key === this.lastSize || this.socket?.readyState !== WebSocket.OPEN) return
    this.lastSize = key
    this.send(resize(s.width, s.height, s.scale))
  }

  releaseSize() {
    this.holdSize = false
    this.sizeChanged()
  }

  private shown = true
  private readonly visibility = () => {
    const on = this.shown && document.visibilityState === 'visible'
    this.send(view(on))
    if (on && this.video.works) this.send(decodes(true))
    if (!on) this.release()
  }

  /** A session in a tab that is not shown stays connected, but gets no pictures. */
  setShown(on: boolean) {
    if (on === this.shown) return
    this.shown = on
    this.visibility()
    if (on) {
      this.screen.layout()
      this.sizeNow()
    }
  }

  // ---- Input -------------------------------------------------------------------

  private put(add: (b: InputBatch) => void, now = false) {
    if (this.viewOnly || this.state.link !== 'open' || this.state.session?.state !== 'connected') return
    add(this.input)
    if (now || this.input.size > 4096) this.flush()
    else if (!this.flushing) {
      // A mouse reports up to 1000 moves a second; one for each picture is enough.
      this.flushing = true
      setTimeout(() => {
        this.flushing = false
        this.flush()
      }, 8)
    }
  }

  private lastMove: Point | undefined
  private flush() {
    if (this.lastMove) {
      this.input.move(this.lastMove.x, this.lastMove.y)
      this.lastMove = undefined
    }
    if (!this.input.empty) this.send(this.input.take())
  }

  private point(p: Point) {
    this.screen.movePointer(p)
    this.put(() => (this.lastMove = p))
    if (this.screen.softCursor) this.screen.follow()
  }

  private pointBy(dx: number, dy: number) {
    const speed = (this.options?.pointer_speed ?? 100) / 100
    // Fast strokes go further, so that one crosses the desktop.
    const gain = (speed * Math.min(1 + Math.hypot(dx, dy) / 20, 3)) / this.screen.placement.scale
    const from = this.pointerExact
    this.exact = { x: from.x + dx * gain, y: from.y + dy * gain }
    this.point(this.screen.clamp(this.exact))
  }
  private exact: Point = { x: 0, y: 0 }
  /** Small strokes add up only when the parts of a pixel are kept. */
  private get pointerExact(): Point {
    const p = this.screen.pointerAt
    return Math.abs(p.x - this.exact.x) < 1 && Math.abs(p.y - this.exact.y) < 1 ? this.exact : p
  }

  private button(button: number, down: boolean) {
    const p = this.screen.pointerAt
    this.lastMove = undefined
    this.put((b) => b.button(button, down, p.x, p.y), true)
  }

  /** Scrolls by pixels; 120 units are one notch of a wheel. */
  private wheel(dx: number, dy: number) {
    const speed = (((this.options?.scroll_speed ?? 100) / 100) * (this.options?.natural_scroll ? -1 : 1) * 120) / 100
    this.wheelRest.x += dx * speed
    this.wheelRest.y += dy * speed
    for (const [axis, vertical] of [
      ['y', true],
      ['x', false],
    ] as const) {
      const units = Math.max(-1200, Math.min(1200, Math.trunc(this.wheelRest[axis])))
      if (Math.abs(units) < 8) continue
      this.wheelRest[axis] -= units
      for (let left = units; left; ) {
        const part = Math.max(-240, Math.min(240, left)) // the most one RDP event carries is 255
        this.put((b) => b.wheel(vertical, part))
        left -= part
      }
    }
  }

  /** Releases every key and button, here and there. */
  release() {
    this.keyboard.reset()
    this.touch.cancel()
    this.lastMove = undefined
    if (this.state.session?.state === 'connected' && !this.viewOnly) {
      this.input.releaseAll()
      this.send(this.input.take())
    }
  }

  chord(keys: string[]) {
    this.keyboard.chord(keys)
    this.focus()
  }

  focus() {
    this.field.focus({ preventScroll: true })
  }

  showKeyboard(on: boolean) {
    this.field.inputMode = on ? 'text' : 'none'
    // A field that has the focus already does not open the keyboard again.
    this.field.blur()
    if (on) this.focus()
    this.set({ keyboard: on })
  }

  private gestured() {
    this.sound.resume()
    if (this.state.remoteTextWaits) void this.writeClipboard()
  }

  private listen() {
    const { box, field } = this
    const o = { signal: this.life.signal }
    const active = { signal: this.life.signal, passive: false }
    this.resetField()
    field.inputMode = 'none'

    box.addEventListener('pointerdown', (e) => {
      this.gestured()
      e.preventDefault()
      if (document.activeElement !== field) this.focus()
      box.setPointerCapture(e.pointerId)
      if (e.pointerType === 'touch') this.touch.down(e.pointerId, { x: e.clientX, y: e.clientY }, e.timeStamp)
      else {
        this.point(this.screen.toRemote(e.clientX, e.clientY))
        this.button(e.button, true)
      }
    }, active)
    box.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') {
        this.touch.move(e.pointerId, { x: e.clientX, y: e.clientY })
        return
      }
      // A second button of a mouse comes as a move.
      if (e.button > 0 || (e.button === 0 && e.buttons !== 0)) this.button(e.button, (e.buttons & [1, 4, 2, 8, 16][e.button]!) !== 0)
      if (this.viewOnly && e.buttons === 1) this.screen.panBy(e.movementX, e.movementY)
      this.point(this.screen.toRemote(e.clientX, e.clientY))
    }, o)
    box.addEventListener('pointerup', (e) => {
      // A finger counts for the browser when it is lifted, a mouse when it is pressed.
      if (e.pointerType !== 'mouse') this.gestured()
      if (e.pointerType === 'touch') this.touch.up(e.pointerId, e.timeStamp)
      else {
        this.point(this.screen.toRemote(e.clientX, e.clientY))
        this.button(e.button, false)
      }
    }, o)
    box.addEventListener('pointercancel', (e) => (e.pointerType === 'touch' ? this.touch.cancel() : this.release()), o)
    box.addEventListener('contextmenu', (e) => e.preventDefault(), active)
    box.addEventListener('auxclick', (e) => e.preventDefault(), active)
    box.addEventListener('wheel', (e) => {
      e.preventDefault()
      if (e.ctrlKey && !e.deltaMode && Math.abs(e.deltaY) < 50 && mac) {
        this.screen.zoomBy(Math.exp(-e.deltaY / 100), e.clientX, e.clientY) // the pinch of a trackpad
        return
      }
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? box.clientHeight : 1
      if (this.viewOnly) this.screen.panBy(-e.deltaX * unit, -e.deltaY * unit)
      else this.wheel(e.deltaX * unit, -e.deltaY * unit)
    }, active)

    field.addEventListener('keydown', (e) => this.keyDown(e), active)
    field.addEventListener('keyup', (e) => {
      if (this.keyboard.release(e)) e.preventDefault()
    }, active)
    field.addEventListener('input', () => this.fieldChanged(), o)
    field.addEventListener('compositionend', () => queueMicrotask(() => this.fieldChanged()), o)
    field.addEventListener('paste', (e) => this.pasted(e), active)
    field.addEventListener('focus', () => {
      this.set({ focused: true })
      void this.readClipboard()
    }, o)
    field.addEventListener('blur', () => {
      this.set({ focused: false, keyboard: false })
      if (this.options?.release_on_blur ?? true) this.release()
    }, o)
    window.addEventListener('blur', () => (this.options?.release_on_blur ?? true) && this.release(), o)
    window.addEventListener('focus', () => this.state.focused && void this.readClipboard(), o)
    window.addEventListener('pagehide', () => this.release(), o)
    window.addEventListener('online', () => this.state.link === 'waiting' && void this.open(), o)
    document.addEventListener('visibilitychange', this.visibility, o)
  }

  private keyDown(e: KeyboardEvent) {
    this.gestured()
    // The way out has to work whatever the remote machine does with keys.
    if (e.code === 'Escape' && e.ctrlKey && e.altKey) {
      e.preventDefault()
      this.release()
      this.field.blur()
      this.hooks.onLeave?.()
      return
    }
    // The screen keyboard and input methods do not say which key it was.
    if (e.isComposing || e.key === 'Process' || e.key === 'Unidentified' || (e.key === 'Dead' && this.keyboard.options.mode === 'text')) return
    if (e.code === 'KeyV' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.repeat && this.mayText().send && !this.viewOnly) {
      // Let the browser paste first: the event has the clipboard without asking
      // for a permission. The key follows when the text is there.
      const { code, key, ctrlKey, altKey, metaKey, repeat } = e
      const lock = ['CapsLock', 'NumLock', 'ScrollLock', 'AltGraph'].filter((n) => e.getModifierState(n))
      const press = () => {
        this.pasting = undefined
        this.keyboard.press({ code, key, ctrlKey, altKey, metaKey, repeat, getModifierState: (n) => lock.includes(n) })
        this.keyboard.release({ code, key })
      }
      this.pasting = { timer: setTimeout(press, 150) }
      this.afterPaste = press
      return
    }
    if (this.keyboard.press(e)) e.preventDefault()
  }
  private afterPaste: () => void = () => {}

  private pasted(e: ClipboardEvent) {
    e.preventDefault()
    const wait = this.pasting
    clearTimeout(wait?.timer)
    const files = [...(e.clipboardData?.files ?? [])]
    if (files.length) {
      // The files have to arrive before the remote machine can paste them.
      this.pasting = undefined
      this.hooks.onFiles?.(files)
      return
    }
    this.sendClipboard(e.clipboardData?.getData('text/plain') ?? '')
    if (wait) setTimeout(this.afterPaste, 30) // the remote machine first has to learn of it
  }

  private resetField() {
    this.typed = filler
    this.field.value = filler
    this.field.setSelectionRange(filler.length, filler.length)
  }

  /** Sends what a screen keyboard changed: its suggestions replace whole words. */
  private fieldChanged() {
    const now = this.field.value
    const old = [...this.typed]
    const next = [...now]
    let same = 0
    while (same < old.length && same < next.length && old[same] === next[same]) same++
    for (let i = old.length; i > same; i--) this.keyboard.chord(['Backspace'])
    this.keyboard.type(next.slice(same).join(''))
    this.typed = now
    if (now.length < 3 || now.length > 300 || now.endsWith('\n')) this.resetField()
  }

  // ---- Clipboard ---------------------------------------------------------------

  mayText() {
    const c = this.options?.clipboard ?? 'disabled'
    return { send: c === 'local_to_remote' || c === 'bidirectional', receive: c === 'remote_to_local' || c === 'bidirectional' }
  }

  /** Puts text on the remote clipboard. Returns whether it was sent. */
  sendClipboard(text: string): boolean {
    if (!text || !this.mayText().send || this.state.session?.state !== 'connected') return false
    const message = sendText(text)
    if (message.length - 1 > (this.state.session.max_text ?? 0)) return false
    if (text !== this.lastSent) this.send(message)
    this.lastSent = text
    return true
  }

  /** Only where the browser already allows it: a question at every focus would be in the way. */
  private async readClipboard() {
    if (!this.mayText().send) return
    try {
      const p = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName })
      if (p.state !== 'granted') return
      const text = await navigator.clipboard.readText()
      if (text !== this.state.remoteText) this.sendClipboard(text)
    } catch {
      // Firefox and Safari have no such permission; there Ctrl+V and the panel do it.
    }
  }

  private async writeClipboard() {
    const text = this.state.remoteText
    if (text === undefined) return
    try {
      await navigator.clipboard.writeText(text)
      this.lastSent = text
      this.set({ remoteTextWaits: false })
    } catch {
      this.set({ remoteTextWaits: true }) // tried again with the next key or click
    }
  }

  /** Types text as keys, for places that refuse to paste. */
  async typeText(text: string, perSecond: number) {
    this.typing?.abort()
    const run = (this.typing = new AbortController())
    const chars = [...text.replaceAll('\r\n', '\n')]
    for (let i = 0; i < chars.length; i++) {
      if (run.signal.aborted || this.state.link !== 'open' || this.state.session?.state !== 'connected') break
      this.keyboard.type(chars[i]!)
      this.set({ typing: { done: i + 1, total: chars.length } })
      await new Promise((r) => setTimeout(r, 1000 / perSecond))
    }
    if (this.typing === run) {
      this.typing = undefined
      this.set({ typing: undefined })
    }
  }

  stopTyping() {
    this.typing?.abort()
  }

  close() {
    this.release()
    this.typing?.abort()
    this.life.abort()
    clearTimeout(this.retry)
    clearTimeout(this.resizeTimer)
    this.resizing.disconnect()
    this.screen.close()
    this.video.close()
    this.sound.close()
    const s = this.socket
    this.socket = undefined
    s?.close(1000)
    this.listeners.clear()
  }
}
