/* global AudioWorkletProcessor, sampleRate, registerProcessor */
// Plays the samples it is sent. A worklet has its own thread, so a busy page
// does not make the sound stutter. It is a file of its own because the content
// security policy allows no inline code.
class Sound extends AudioWorkletProcessor {
  constructor() {
    super()
    this.queue = []
    this.at = 0
    this.held = 0 // frames that wait
    this.waiting = true
    this.port.onmessage = ({ data }) => {
      if (data === null) {
        this.queue = []
        this.held = this.at = 0
        this.waiting = true
        return
      }
      this.queue.push(data)
      this.held += data[0].length
      // Never more than 300 ms behind: skip to 100 ms.
      if (this.held > sampleRate * 0.3)
        while (this.queue.length > 1 && this.held > sampleRate * 0.1) {
          this.held -= this.queue.shift()[0].length - this.at
          this.at = 0
        }
    }
  }

  process(_, [out]) {
    if (this.waiting && this.held < sampleRate * 0.06) return true
    this.waiting = false
    let i = 0
    const size = out[0].length
    while (i < size && this.queue.length) {
      const part = this.queue[0]
      const n = Math.min(size - i, part[0].length - this.at)
      for (let c = 0; c < out.length; c++) out[c].set(part[Math.min(c, part.length - 1)].subarray(this.at, this.at + n), i)
      i += n
      this.at += n
      this.held -= n
      if (this.at === part[0].length) {
        this.queue.shift()
        this.at = 0
      }
    }
    if (!this.queue.length) this.waiting = true
    return true
  }
}

registerProcessor('sound', Sound)
