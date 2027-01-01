import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Sound, soundLine, type SoundReport } from './sound'

let contexts: FakeContext[] = []
let first: AudioContextState | 'interrupted' = 'running'
let module = () => Promise.resolve()

class FakeContext {
  state = first
  onstatechange: () => void = () => {}
  destination = {}
  audioWorklet = { addModule: () => module() }
  constructor(readonly options: AudioContextOptions) {
    contexts.push(this)
  }
  createGain = () => ({ gain: { value: 1 }, connect: () => {} })
  to(state: FakeContext['state']) {
    this.state = state
    this.onstatechange()
  }
  resume = vi.fn(() => Promise.resolve(this.to('running')))
  close = vi.fn(() => Promise.resolve(this.to('closed')))
}

class FakeNode {
  static sent: unknown[] = []
  port = { postMessage: (m: unknown) => FakeNode.sent.push(m) }
  connect = (to: unknown) => to
}

function block(rate = 44100) {
  const m = new DataView(new ArrayBuffer(9 + 8))
  m.setUint32(1, rate, true)
  m.setUint16(5, 2, true)
  return m
}

const made: Sound[] = []
function open() {
  const sound = new Sound()
  made.push(sound)
  return sound
}

const settled = () => new Promise((done) => setTimeout(done))

beforeEach(() => {
  contexts = []
  first = 'running'
  module = () => Promise.resolve()
  FakeNode.sent = []
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('AudioWorkletNode', FakeNode)
})
afterEach(() => {
  // The page remembers who is heard.
  made.splice(0).forEach((s) => s.close())
  vi.unstubAllGlobals()
})

test('plays once it is ready', async () => {
  const sound = open()
  expect(sound.state).toBe('idle')
  sound.play(block())
  expect(sound.state).toBe('idle')
  await settled()
  expect(sound.state).toBe('playing')
  sound.play(block())
  expect(FakeNode.sent).toHaveLength(1)
})

test.each(['suspended', 'interrupted'] as const)('waits for a click while %s', async (state) => {
  first = state
  const sound = open()
  const blocked = vi.fn()
  sound.onBlocked = blocked
  sound.play(block())
  await settled()
  expect(sound.state).toBe('waiting')
  expect(blocked).toHaveBeenLastCalledWith(true)
  sound.resume()
  await settled()
  expect(sound.state).toBe('playing')
  expect(blocked).toHaveBeenLastCalledWith(false)
})

test('a call on the phone interrupts it, and a tap brings it back', async () => {
  const sound = open()
  sound.play(block())
  await settled()
  contexts[0]!.to('interrupted')
  expect(sound.state).toBe('waiting')
  sound.resume()
  expect(sound.state).toBe('playing')
})

test('an iPhone on silent plays it, and keeps its music while this is muted', async () => {
  const session = { type: 'auto' }
  vi.stubGlobal('navigator', { audioSession: session })
  const sound = open()
  sound.setVolume(1)
  expect(session.type).toBe('auto')
  sound.play(block())
  expect(session.type).toBe('playback')
  sound.setVolume(0)
  expect(session.type).toBe('auto')
  sound.setVolume(0.5)
  expect(session.type).toBe('playback')
  sound.close()
  expect(session.type).toBe('auto')
})

test('one muted or closed desktop does not silence another on silent', async () => {
  const session = { type: 'auto' }
  vi.stubGlobal('navigator', { audioSession: session })
  const [first, second] = [open(), open()]
  first.play(block())
  second.setVolume(0)
  expect(session.type).toBe('playback')
  second.play(block())
  expect(session.type).toBe('playback')
  second.close()
  expect(session.type).toBe('playback')
  first.setVolume(0)
  expect(session.type).toBe('auto')
})

test('says that it needs HTTPS', async () => {
  vi.stubGlobal('isSecureContext', false)
  const sound = open()
  sound.play(block())
  await settled()
  expect(sound.state).toBe('insecure')
  expect(contexts).toHaveLength(0)
})

test('says that the browser cannot play it', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  module = () => Promise.reject(new Error('no worklet'))
  const sound = open()
  sound.play(block())
  await settled()
  expect(sound.state).toBe('failed')
  expect(warn).toHaveBeenCalledOnce()
  // Another rate is tried again.
  module = () => Promise.resolve()
  sound.play(block(48000))
  await settled()
  expect(sound.state).toBe('playing')
})

test('the statistics name the first thing in the way', () => {
  const r: SoundReport = { state: 'agreed', channel: 'rdpsnd', offered: ['AAC', 'PCM'], codec: 'PCM', rate: 44100, channels: 2, blocks: 0 }
  expect(soundLine(undefined, 'idle', false)).toBe('–')
  expect(soundLine(null, 'idle', false)).toBe('Not played in the browser')
  expect(soundLine({ ...r, state: 'none' }, 'idle', false)).toBe('The machine offers none')
  expect(soundLine({ ...r, state: 'no_format', offered: ['AAC'] }, 'idle', false)).toBe('No common format: the machine offers AAC')
  expect(soundLine(r, 'idle', false)).toBe('PCM 44.1 kHz stereo, nothing received')
  const some = { ...r, blocks: 12 }
  expect(soundLine(some, 'waiting', false)).toBe('Waiting for a click: PCM 44.1 kHz stereo, 12 blocks')
  expect(soundLine(some, 'insecure', false)).toBe('Needs HTTPS: PCM 44.1 kHz stereo, 12 blocks')
  expect(soundLine(some, 'failed', false)).toBe('The browser cannot play it: PCM 44.1 kHz stereo, 12 blocks')
  expect(soundLine(some, 'playing', false)).toBe('Playing: PCM 44.1 kHz stereo, 12 blocks')
  expect(soundLine(some, 'playing', true)).toBe('Muted: PCM 44.1 kHz stereo, 12 blocks')
  expect(soundLine({ ...r, undecoded: 3 }, 'idle', false)).toBe('PCM 44.1 kHz stereo, 3 blocks could not be decoded')
  expect(soundLine({ ...some, undecoded: 3 }, 'playing', false)).toBe('Playing: PCM 44.1 kHz stereo, 12 blocks, 3 blocks could not be decoded')
})
