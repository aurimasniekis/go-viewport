/**
 * Keys by their position (KeyboardEvent.code) as PC scancodes, set 1. 0x100
 * marks the extended ones. Pause has no scancode of one key and is left out.
 */
export const scancodes: Record<string, number> = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07, Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b, Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e,
  Tab: 0x0f, KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18, KeyP: 0x19, BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c,
  ControlLeft: 0x1d, KeyA: 0x1e, KeyS: 0x1f, KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27, Quote: 0x28, Backquote: 0x29,
  ShiftLeft: 0x2a, Backslash: 0x2b, KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x36,
  NumpadMultiply: 0x37, AltLeft: 0x38, Space: 0x39, CapsLock: 0x3a, F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f, F6: 0x40, F7: 0x41, F8: 0x42, F9: 0x43, F10: 0x44,
  NumLock: 0x45, ScrollLock: 0x46, Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4a, Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d, NumpadAdd: 0x4e, Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53,
  IntlBackslash: 0x56, F11: 0x57, F12: 0x58, KanaMode: 0x70, IntlRo: 0x73, Convert: 0x79, NonConvert: 0x7b, IntlYen: 0x7d,
  NumpadEnter: 0x11c, ControlRight: 0x11d, NumpadDivide: 0x135, PrintScreen: 0x137, AltRight: 0x138, Home: 0x147, ArrowUp: 0x148, PageUp: 0x149, ArrowLeft: 0x14b, ArrowRight: 0x14d, End: 0x14f, ArrowDown: 0x150, PageDown: 0x151, Insert: 0x152, Delete: 0x153,
  MetaLeft: 0x15b, MetaRight: 0x15c, ContextMenu: 0x15d,
} // prettier-ignore

/** Shortcuts browsers and operating systems keep for themselves, for the menu. */
export const shortcuts: { label: string; keys: string[] }[] = [
  { label: 'Ctrl + Alt + Delete', keys: ['ControlLeft', 'AltLeft', 'Delete'] },
  { label: 'Alt + Tab', keys: ['AltLeft', 'Tab'] },
  { label: 'Alt + F4', keys: ['AltLeft', 'F4'] },
  { label: 'Windows', keys: ['MetaLeft'] },
  { label: 'Windows + D (desktop)', keys: ['MetaLeft', 'KeyD'] },
  { label: 'Windows + E (files)', keys: ['MetaLeft', 'KeyE'] },
  { label: 'Windows + L (lock)', keys: ['MetaLeft', 'KeyL'] },
  { label: 'Windows + R (run)', keys: ['MetaLeft', 'KeyR'] },
  { label: 'Ctrl + Shift + Esc (task manager)', keys: ['ControlLeft', 'ShiftLeft', 'Escape'] },
  { label: 'Ctrl + W', keys: ['ControlLeft', 'KeyW'] },
  { label: 'Print Screen', keys: ['PrintScreen'] },
  { label: 'Escape', keys: ['Escape'] },
]

export type Modifier = 'ControlLeft' | 'AltLeft' | 'ShiftLeft' | 'MetaLeft'

export interface KeyOptions {
  mode: 'physical' | 'text'
  command: 'control' | 'windows'
  mac: boolean
  /** The remote machine takes no characters: they are written with the keys of its layout. */
  keysOnly: boolean
  layout: string
}

export interface KeySink {
  key: (down: boolean, scancode: number) => void
  unicode: (down: boolean, char: string) => void
  locks: (flags: number) => void
  /** No key of the layout writes this character. */
  missing: (char: string) => void
}

type Pressed = { scancode: number } | { char: string }

/** Keyboard turns the browser's key events into the remote machine's keys, and knows which are down. */
export class Keyboard {
  options: KeyOptions = { mode: 'physical', command: 'control', mac: false, keysOnly: false, layout: '' }
  /** Keys of the bar that count for the next key ("once") or until pressed again. */
  readonly sticky = new Map<Modifier, 'once' | 'locked'>()
  onSticky: () => void = () => {}
  private readonly down = new Map<string, Pressed>()
  private lockState = -1

  constructor(private readonly sink: KeySink) {}

  /** Returns whether the key was taken, so that the browser must not act on it. */
  press(e: Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'repeat' | 'getModifierState'>): boolean {
    this.syncLocks(e)
    const scancode = this.codeOf(e.code)
    // The right Alt of many layouts is Control and Alt together: with it the character counts.
    const altGraph = e.getModifierState('AltGraph') || (this.options.mac && e.altKey)
    const shortcut = (e.ctrlKey || e.altKey || e.metaKey) && !altGraph
    const printable = [...e.key].length === 1
    if (this.options.mode === 'text' && printable && !shortcut && !this.sticky.size && !this.options.keysOnly) {
      if (altGraph) this.lift('ControlLeft', 'AltLeft', 'AltRight')
      this.down.set(e.code || e.key, { char: e.key })
      this.sink.unicode(true, e.key)
      return true
    }
    if (scancode === undefined) {
      if (!printable) return false
      this.type(e.key) // a screen keyboard has no positions
      return true
    }
    this.down.set(e.code, { scancode })
    this.withSticky(e.code, () => this.sink.key(true, scancode))
    if (this.options.mac && e.metaKey && !e.code.startsWith('Meta')) this.lift(e.code) // macOS never reports its release
    if (e.code === 'CapsLock' && this.options.mac) this.lift(e.code)
    return true
  }

  release(e: Pick<KeyboardEvent, 'code' | 'key'>): boolean {
    const known = this.down.has(e.code || e.key)
    this.lift(e.code || e.key)
    return known
  }

  /** Presses keys together and lets go of them, whatever the real ones do. */
  chord(codes: string[]) {
    const list = codes.map((c) => scancodes[c]).filter((c) => c !== undefined)
    this.withSticky(codes[0] ?? '', () => {
      for (const c of list) this.sink.key(true, c)
      for (const c of list.toReversed()) this.sink.key(false, c)
    })
  }

  /** Types text as characters, not as keys. */
  type(text: string) {
    for (const char of text.replaceAll('\r\n', '\n')) {
      if (char === '\n') this.chord(['Enter'])
      else if (char === '\t') this.chord(['Tab'])
      else {
        const code = this.sticky.size ? letterCode(char) : undefined
        if (code) this.chord([code]) // Ctrl from the bar needs a key
        else if (this.options.keysOnly) this.strike(char)
        else {
          this.sink.unicode(true, char)
          this.sink.unicode(false, char)
        }
      }
    }
  }

  private strike(char: string) {
    const keys = keysFor(char, this.options.layout)
    if (keys) this.chord(keys)
    else this.sink.missing(char)
  }

  /** Off, for the next key, until pressed again, off. */
  toggle(m: Modifier) {
    const now = this.sticky.get(m)
    if (!now) {
      this.sticky.set(m, 'once')
      this.sink.key(true, scancodes[m]!)
    } else if (now === 'once') this.sticky.set(m, 'locked')
    else this.drop(m)
    this.onSticky()
  }

  /** Forgets every key. The caller tells the remote machine to release them. */
  reset() {
    this.down.clear()
    this.lockState = -1
    if (this.sticky.size) {
      this.sticky.clear()
      this.onSticky()
    }
  }

  private codeOf(code: string): number | undefined {
    if (this.options.mac && this.options.command === 'control') {
      if (code === 'MetaLeft') return scancodes.ControlLeft
      if (code === 'MetaRight') return scancodes.ControlRight
    }
    return scancodes[code]
  }

  private lift(...codes: string[]) {
    for (const code of codes) {
      const p = this.down.get(code)
      if (!p) continue
      this.down.delete(code)
      if ('char' in p) this.sink.unicode(false, p.char)
      else this.sink.key(false, p.scancode)
    }
  }

  private drop(m: Modifier) {
    this.sticky.delete(m)
    this.sink.key(false, scancodes[m]!)
  }

  private withSticky(code: string, send: () => void) {
    send()
    if (/^(Control|Alt|Shift|Meta)/.test(code)) return
    let changed = false
    for (const [m, how] of this.sticky)
      if (how === 'once') {
        this.drop(m)
        changed = true
      }
    if (changed) this.onSticky()
  }

  private syncLocks(e: Pick<KeyboardEvent, 'code' | 'getModifierState'>) {
    if (['CapsLock', 'NumLock', 'ScrollLock'].includes(e.code)) {
      this.lockState = -1 // the key itself changes it
      return
    }
    // A Mac has no Num Lock, and its number pad always writes numbers.
    const flags = (e.getModifierState('ScrollLock') ? 1 : 0) | (this.options.mac || e.getModifierState('NumLock') ? 2 : 0) | (e.getModifierState('CapsLock') ? 4 : 0)
    if (flags !== this.lockState) {
      this.lockState = flags
      this.sink.locks(flags)
    }
  }
}

const plain = "`1234567890-=[]\\;',./"
const shifted = '~!@#$%^&*()_+{}|:"<>?'
const places = ['Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash']
// The Lithuanian layout has letters where the American one has digits, which move behind AltGr.
const lithuanian: Record<string, string> = { Digit1: 'ąĄ', Digit2: 'čČ', Digit3: 'ęĘ', Digit4: 'ėĖ', Digit5: 'įĮ', Digit6: 'šŠ', Digit7: 'ųŲ', Digit8: 'ūŪ', Equal: 'žŽ' }

/** The keys that write a character. Layouts other than the American and the Lithuanian one are taken for American. */
export function keysFor(char: string, layout: string): string[] | undefined {
  if (char === ' ') return ['Space']
  if (/^[a-z]$/.test(char)) return [`Key${char.toUpperCase()}`]
  if (/^[A-Z]$/.test(char)) return ['ShiftLeft', `Key${char}`]
  const lt = layout === '0x00000427'
  if (lt)
    for (const [code, pair] of Object.entries(lithuanian)) {
      const at = pair.indexOf(char)
      if (at >= 0) return at ? ['ShiftLeft', code] : [code]
    }
  const shift = shifted.includes(char)
  const code = places[(shift ? shifted : plain).indexOf(char)]
  if (!code) return undefined
  return [...(lt && code in lithuanian ? ['AltRight'] : []), ...(shift ? ['ShiftLeft'] : []), code]
}

function letterCode(char: string): string | undefined {
  if (/^[a-z]$/i.test(char)) return `Key${char.toUpperCase()}`
  if (/^\d$/.test(char)) return `Digit${char}`
  return { ' ': 'Space', '-': 'Minus', '=': 'Equal', ',': 'Comma', '.': 'Period', '/': 'Slash', ';': 'Semicolon', '[': 'BracketLeft', ']': 'BracketRight' }[char]
}
