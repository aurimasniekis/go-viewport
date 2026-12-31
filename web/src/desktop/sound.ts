/** Sound plays the audio of the remote machine. Browsers start it only after a click or a key. */
export class Sound {
  private context: AudioContext | undefined
  private node: AudioWorkletNode | undefined
  private gain: GainNode | undefined
  private rate = 0
  private volume = 1
  private closed = false
  /** Whether the browser waits for a click before it plays. */
  onBlocked: (blocked: boolean) => void = () => {}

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
    this.node = undefined
    try {
      const context = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' })
      this.context = context
      context.onstatechange = () => context === this.context && this.onBlocked(context.state === 'suspended')
      await context.audioWorklet.addModule('/sound-worklet.js')
      if (context !== this.context) return
      const node = new AudioWorkletNode(context, 'sound', { numberOfInputs: 0, outputChannelCount: [2] })
      this.gain = context.createGain()
      this.gain.gain.value = this.volume
      node.connect(this.gain).connect(context.destination)
      this.node = node
      this.onBlocked(context.state === 'suspended')
    } catch {
      this.onBlocked(false) // no sound is not worth an error in the way of the desktop
    }
  }

  /** Call from a click or key: that is when a browser allows sound. */
  resume() {
    if (this.context?.state === 'suspended') void this.context.resume()
  }

  setVolume(v: number) {
    this.volume = v
    if (this.gain) this.gain.gain.value = v
  }

  clear() {
    this.node?.port.postMessage(null)
  }

  close() {
    this.closed = true
    void this.context?.close()
    this.context = undefined
  }
}
