import net from 'node:net'
import { expect, startServer, test as base } from './fixtures'
import { closeDesktop, container, create, desktop, inside, surface } from './rdp'

/**
 * Not a test but a measurement: how long a key takes to change the picture, and
 * what a slow line does to moving pictures. "make measure" prints the numbers
 * that docs/performance.md shows.
 */
base.skip(!container || !process.env.VIEWPORT_MEASURE, 'run make measure')
base.describe.configure({ mode: 'serial', timeout: 90_000 })

/** The line between the browser and the server: one way in ms, and Mbit/s to the browser. */
const line = { delay: 0, rate: Infinity }
/** What a router in between holds before it slows the sender down. */
const HELD = 64 << 10

function pass(from: net.Socket, to: net.Socket, down: boolean) {
  const queue: { at: number; data: Buffer }[] = []
  let free = 0
  let held = 0
  let timer: NodeJS.Timeout | undefined
  const pump = () => {
    timer = undefined
    while (queue[0] && queue[0].at <= performance.now()) {
      const { data } = queue.shift()!
      held -= data.length
      to.write(data)
    }
    if (held < HELD) from.resume()
    if (queue[0]) timer = setTimeout(pump, Math.max(1, queue[0].at - performance.now()))
  }
  from.on('data', (data: Buffer) => {
    const now = performance.now()
    free = Math.max(now, free) + (down ? (data.length * 8) / (line.rate * 1000) : 0)
    queue.push({ at: free + line.delay, data })
    held += data.length
    if (held >= HELD) from.pause()
    if (!timer) pump()
  })
  from.on('error', () => to.destroy())
  from.on('close', () => to.destroy())
}

const test = base.extend<object, { server: Awaited<ReturnType<typeof startServer>> }>({
  server: [
    async ({}, use) => {
      let port = 0
      const proxy = net.createServer({ noDelay: true }, (from) => {
        const to = net.connect({ port, host: '127.0.0.1', noDelay: true })
        pass(from, to, false)
        pass(to, from, true)
      })
      await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done))
      const url = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`
      const s = await startServer('measure', { env: { VIEWPORT_HTTP_EXTERNAL_URL: url } })
      port = Number(new URL(s.own).port)
      await use({ ...s, url })
      proxy.close()
      await s.stop()
    },
    { scope: 'worker' },
  ],
})
test.afterEach(async ({ page }) => {
  Object.assign(line, { delay: 0, rate: Infinity })
  await closeDesktop(page)
})

const at = (sorted: number[], q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!)

test('a desktop to measure', async ({ page }) => create(page))

for (const [name, delay, rate] of [['local', 0, Infinity], ['20 ms there and back, 50 Mbit/s', 10, 50], ['80 ms, 10 Mbit/s', 40, 10], ['80 ms, 2 Mbit/s', 40, 2]] as const) {
  test(name, async ({ page }) => {
    // The moment a picture was put on the canvas.
    await page.addInitScript(() => {
      const w = window as unknown as { drawnAt: number }
      for (const f of ['drawImage', 'putImageData', 'fillRect'] as const) {
        const real = CanvasRenderingContext2D.prototype[f] as (...a: unknown[]) => void
        CanvasRenderingContext2D.prototype[f] = function (this: CanvasRenderingContext2D, ...a: unknown[]) {
          real.apply(this, a)
          w.drawnAt = performance.now()
        } as never
      }
    })
    let bytes = 0
    let frames = 0
    let saving = 0
    let age = 0
    page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
      const b = payload as Buffer
      bytes += b.length
      if (b[0] === 0x10) frames++
      if (b[0] === 0x40) ({ saving, frame_ms: age } = JSON.parse(b.subarray(1).toString()) as { saving: number; frame_ms: number })
    })) // prettier-ignore
    await desktop(page)
    await page.mouse.click(200, 150)
    await expect(surface(page)).toBeFocused()
    Object.assign(line, { delay, rate })
    const keys = () =>
      surface(page).evaluate(async (el, n) => {
        const w = window as unknown as { drawnAt: number }
        const out: number[] = []
        for (let i = 0; i < n; i++) {
          await new Promise((r) => setTimeout(r, 90 + Math.random() * 30))
          const start = performance.now()
          for (const kind of ['keydown', 'keyup']) el.dispatchEvent(new KeyboardEvent(kind, { code: 'KeyA', key: 'a', bubbles: true, cancelable: true }))
          while (w.drawnAt < start && performance.now() - start < 3000) await new Promise((r) => setTimeout(r, 1))
          out.push(w.drawnAt - start)
        }
        return out.sort((a, b) => a - b)
      }, 60)
    const quiet = await keys()
    // Moving pictures as a video has them: 800 by 600, 25 each second.
    inside('mkdir -p ../m; for i in 1 2 3 4 5 6 7 8; do [ -e ../m/$i.png ] || convert -size 800x600 -seed $i plasma:fractal ../m/$i.png; done; setsid animate -delay 4 ../m/*.png >/dev/null 2>&1 &')
    await page.waitForTimeout(8_000)
    ;[bytes, frames] = [0, 0]
    await page.waitForTimeout(5_000)
    const [b, f, s] = [bytes, frames, saving]
    inside('pkill animate || true')
    console.log(`MEASURED | ${name} | ${at(quiet, 0.5)} | ${at(quiet, 0.95)} | ${(f / 5).toFixed(1)} | ${((b * 8) / 5e6).toFixed(1)} | ${Math.round(age)} | ${s} |`)
  })
}
