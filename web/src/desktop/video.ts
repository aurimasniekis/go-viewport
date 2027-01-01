import type { VideoPicture } from './wire'

/** A decoder that says nothing for so long keeps pictures back, or does not work. */
const PATIENCE = 2000
/** After this many failures the desktop comes in the other way for good. */
const TRIES = 3

/** 64 by 32 pixels in H.264: 51, 102, 204 on the left and 232, 232, 232 on the right. */
const SAMPLE = 'AAAAAWdCwAraEWm4CGgIPCAQqAAAAAFozgFssgAAAWWIhDoRigACpLHAAFWyOAAJdsn4f/4IooAAr1eOAAKtscAAS7JOuunrwA=='

/** Whether a decoder gives a picture at once and in the right colours. Firefox on a Mac does not. */
async function proves(hardwareAcceleration: HardwareAcceleration): Promise<boolean> {
  const config: VideoDecoderConfig = { codec: 'avc1.42C00A', optimizeForLatency: true, hardwareAcceleration }
  if (!(await VideoDecoder.isConfigSupported(config)).supported) return false
  let decoder: VideoDecoder | undefined
  let late: ReturnType<typeof setTimeout> | undefined
  const picture = await new Promise<VideoFrame | null>((done) => {
    decoder = new VideoDecoder({ output: done, error: () => done(null) })
    decoder.configure(config)
    decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: 0, data: Uint8Array.from(atob(SAMPLE), (c) => c.charCodeAt(0)) }))
    late = setTimeout(() => done(null), PATIENCE)
  })
  clearTimeout(late)
  try {
    const paint = new OffscreenCanvas(64, 32).getContext('2d', { willReadFrequently: true })
    if (!picture || !paint) return false
    paint.drawImage(picture, 0, 0)
    const near = (x: number, colour: number[]) => paint.getImageData(x, 16, 1, 1).data.slice(0, 3).every((v, i) => Math.abs(v - colour[i]!) < 5)
    return near(16, [51, 102, 204]) && near(48, [232, 232, 232])
  } finally {
    picture?.close()
    if (decoder?.state !== 'closed') decoder?.close()
  }
}

/** The way this browser decodes H.264, or none. Found out once for a page. */
let way: Promise<HardwareAcceleration | undefined> | undefined
async function find(): Promise<HardwareAcceleration | undefined> {
  // A graphics chip refuses desktops above its size, and starts slower.
  for (const how of ['prefer-software', 'no-preference'] as const) if (await proves(how).catch(() => false)) return how
  return undefined
}

/**
 * Video decodes the H.264 of the machine. The browser has a decoder for it only
 * on a page that came over HTTPS, or from this computer.
 */
export class Video {
  /** Whether the server may send H.264. Told again after each change. */
  onChange: (works: boolean) => void = () => {}
  private decoder: VideoDecoder | undefined
  private config = ''
  private waiting = new Map<number, (picture: VideoFrame | null) => void>()
  private failures = 0
  private retry: ReturnType<typeof setTimeout> | undefined
  private how: HardwareAcceleration | undefined
  private closed = false

  constructor() {
    if (typeof VideoDecoder === 'undefined') return
    void (way ??= find()).then((how) => {
      this.how = how
      if (this.works) this.onChange(true)
    })
  }

  get works() {
    return !!this.how && !this.closed && !this.retry && this.failures < TRIES
  }

  /** Decodes a picture. Null means that it cannot be shown, and that the server was told. */
  decode(p: VideoPicture): Promise<VideoFrame | null> {
    if (p.codec) this.configure(p.codec, p.width, p.height)
    const decoder = this.decoder
    if (!decoder) return Promise.resolve(null)
    return new Promise((done) => {
      const late = setTimeout(() => this.fail(decoder, true), PATIENCE)
      this.waiting.set(p.id, (picture) => {
        clearTimeout(late)
        done(picture)
      })
      try {
        decoder.decode(new EncodedVideoChunk({ type: p.codec ? 'key' : 'delta', timestamp: p.id, data: p.data }))
      } catch {
        this.fail(decoder)
      }
    })
  }

  private configure(codec: string, width: number, height: number) {
    const config = `${codec} ${width} ${height}`
    if (this.decoder?.state === 'configured' && this.config === config) return
    this.drop()
    const decoder: VideoDecoder = new VideoDecoder({
      output: (picture) => {
        const done = this.waiting.get(picture.timestamp)
        this.waiting.delete(picture.timestamp)
        if (done) done(picture)
        else picture.close()
      },
      error: () => this.fail(decoder),
    })
    this.decoder = decoder
    this.config = config
    try {
      decoder.configure({ codec, optimizeForLatency: true, hardwareAcceleration: this.how })
    } catch {
      this.fail(decoder)
    }
  }

  private fail(decoder: VideoDecoder, late = false) {
    if (this.decoder !== decoder) return
    this.drop()
    // Each wait is a desktop that stands still, so there is no second one.
    this.failures += late ? TRIES : 1
    this.onChange(false)
    clearTimeout(this.retry)
    // A browser takes a decoder back at times, and has one again later.
    this.retry = setTimeout(() => {
      this.retry = undefined
      if (this.works) this.onChange(true)
    }, 2000)
  }

  private drop() {
    const { decoder, waiting } = this
    this.decoder = undefined
    this.waiting = new Map()
    if (decoder && decoder.state !== 'closed') decoder.close()
    for (const done of waiting.values()) done(null)
  }

  close() {
    this.closed = true
    clearTimeout(this.retry)
    this.drop()
  }
}
