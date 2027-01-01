/** How far the sound of the machine came, as the worker counts it. */
export interface SoundReport {
  state: 'none' | 'no_format' | 'agreed'
  channel: string
  /** The codecs the machine offered. */
  offered: string[]
  codec: string
  rate: number
  channels: number
  blocks: number
  /** Blocks that arrived and gave no samples. */
  undecoded?: number
}

/** How far it comes in this browser. `idle`: nothing arrived yet, or it is being prepared. */
export type Playing = 'idle' | 'insecure' | 'failed' | 'waiting' | 'playing'

/** The line for the statistics: the first thing that keeps sound from being heard. */
export function soundLine(r: SoundReport | null | undefined, playing: Playing, muted: boolean): string {
  if (r === undefined) return '–'
  if (r === null) return 'Not played in the browser'
  if (r.state === 'none') return 'The machine offers none'
  if (r.state === 'no_format') return `No common format: the machine offers ${r.offered.join(', ') || 'nothing'}`
  const format = `${r.codec} ${r.rate / 1000} kHz ${r.channels === 1 ? 'mono' : 'stereo'}`
  const lost = r.undecoded ? `${r.undecoded} blocks could not be decoded` : ''
  if (!r.blocks) return `${format}, ${lost || 'nothing received'}`
  const what = {
    idle: 'Starting',
    insecure: 'Needs HTTPS',
    failed: 'The browser cannot play it',
    waiting: 'Waiting for a click',
    playing: muted ? 'Muted' : 'Playing',
  }[playing]
  return `${what}: ${format}, ${r.blocks} blocks${lost && `, ${lost}`}`
}

/** The open sounds of the page that are not muted. */
const audible = new Set<Sound>()

/** Sound plays the audio of the remote machine. Browsers start it only after a click or a key. */
export class Sound {
  private context: AudioContext | undefined
  private node: AudioWorkletNode | undefined
  private gain: GainNode | undefined
  private rate = 0
  private volume = 1
  private closed = false
  private broken: 'insecure' | 'failed' | undefined
  /** Whether the browser waits for a click before it plays. */
  onBlocked: (blocked: boolean) => void = () => {}

  get state(): Playing {
    if (this.broken) return this.broken
    if (!this.context) return 'idle'
    if (this.blocked) return 'waiting'
    return this.node ? 'playing' : 'idle'
  }

  /** An iPhone also interrupts sound, for a call or when the page was hidden. */
  private get blocked() {
    return this.context !== undefined && this.context.state !== 'running' && this.context.state !== 'closed'
  }

  play(m: DataView<ArrayBuffer>) {
    const rate = m.getUint32(1, true)
    const channels = m.getUint16(5, true)
    if (this.closed || !channels || rate < 8000 || rate > 96000) return
    if (rate !== this.rate) void this.open(rate)
    if (!this.node || this.context?.state !== 'running') return
    const frames = Math.floor((m.byteLength - 9) / 2 / channels)
    const parts = Array.from({ length: channels }, (_, c) => {
      const out = new Float32Array(frames)
      for (let i = 0; i < frames; i++) out[i] = m.getInt16(9 + (i * channels + c) * 2, true) / 32768
      return out
    })
    this.node.port.postMessage(
      parts,
      parts.map((p) => p.buffer),
    )
  }

  private async open(rate: number) {
    this.rate = rate
    void this.context?.close()
    this.context = this.node = this.broken = undefined
    // Without HTTPS a browser has no worklet.
    if (!window.isSecureContext) {
      this.broken = 'insecure'
      return
    }
    try {
      const context = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' })
      this.context = context
      this.claim()
      context.onstatechange = () => context === this.context && this.onBlocked(this.blocked)
      await context.audioWorklet.addModule('/sound-worklet.js')
      if (context !== this.context) return
      const node = new AudioWorkletNode(context, 'sound', { numberOfInputs: 0, outputChannelCount: [2] })
      this.gain = context.createGain()
      this.gain.gain.value = this.volume
      node.connect(this.gain).connect(context.destination)
      this.node = node
      this.onBlocked(this.blocked)
    } catch (e) {
      if (this.closed || rate !== this.rate) return
      // No sound is not worth an error in the way of the desktop. The statistics say it.
      console.warn('sound cannot be played', e)
      this.broken = 'failed'
      this.claim()
      this.onBlocked(false)
    }
  }

  /** Call from a click or key: that is when a browser allows sound. */
  resume() {
    if (this.blocked) void this.context?.resume().catch(() => {}) // the next click tries again
  }

  /**
   * An iPhone with its switch on silent mutes the sound of a page that does not
   * say it plays something (bugs.webkit.org/show_bug.cgi?id=251532). Saying so
   * stops music of other apps, so only while a sound is heard. The page has one
   * such session, and several desktops.
   */
  private claim() {
    const session = (navigator as { audioSession?: { type: string } }).audioSession
    if (this.context && !this.broken && this.volume > 0) audible.add(this)
    else audible.delete(this)
    if (session) session.type = audible.size ? 'playback' : 'auto'
  }

  setVolume(v: number) {
    this.volume = v
    this.claim()
    if (this.gain) this.gain.gain.value = v
  }

  clear() {
    this.node?.port.postMessage(null)
  }

  close() {
    this.closed = true
    void this.context?.close()
    this.context = undefined
    this.claim()
  }
}
