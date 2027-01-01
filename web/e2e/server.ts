import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const BIN = process.env.VIEWPORT_BIN ?? path.resolve('../bin/viewport')
export const ADMIN = { username: 'admin', password: 'e2e-admin-password' }

/** The one-time token of the first administrator stays in the log until it is used; nothing that is kept has it. */
export const masked = (log: string) => log.replace(/(setup_token\W+)[^\s"]+/g, '$1<masked>')

const running = new Set<ChildProcess>()
// A worker that dies must not leave servers behind.
process.on('exit', () => running.forEach((c) => c.kill('SIGKILL')))

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

export interface Server {
  url: string
  /** Where it listens, whatever address people use. */
  own: string
  /** What it wrote so far. */
  log: () => string
  stop: () => Promise<void>
}

/** startServer runs the real server on a free port. The data directory is new, unless `keep`. */
export async function startServer(name: string, { env = {}, keep = false, admin = true }: { env?: Record<string, string>; keep?: boolean; admin?: boolean } = {}): Promise<Server> {
  const dir = path.resolve('.e2e', name)
  if (!keep) rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const listen = `127.0.0.1:${await freePort()}`
  const url = `http://${listen}`
  const file = path.join(dir, 'server.log')
  const log = () => readFileSync(file, 'utf8')
  const fd = openSync(file, 'a')
  const own = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VIEWPORT_')))
  const child = spawn(BIN, ['serve'], {
    cwd: dir,
    stdio: ['ignore', fd, fd],
    env: {
      ...own,
      VIEWPORT_HTTP_LISTEN: listen,
      VIEWPORT_HTTP_EXTERNAL_URL: url,
      VIEWPORT_DATA_DIR: path.join(dir, 'data'),
      VIEWPORT_FEATURES_MCP: 'true',
      VIEWPORT_FEATURES_PULSE: 'true',
      VIEWPORT_FEATURES_WEBHOOKS: 'true',
      VIEWPORT_FEATURES_TERRALINK: 'true',
      ...(admin ? { VIEWPORT_BOOTSTRAP_USERNAME: ADMIN.username, VIEWPORT_BOOTSTRAP_PASSWORD: ADMIN.password } : {}),
      ...env,
    },
  })
  closeSync(fd)
  running.add(child)
  child.on('exit', () => running.delete(child))
  const deadline = Date.now() + 15_000
  for (;;) {
    if (child.exitCode !== null) throw new Error(`the server ended with ${child.exitCode}:\n${masked(log()).slice(-3000)}`)
    if (Date.now() > deadline) throw new Error(`the server is not ready:\n${masked(log()).slice(-3000)}`)
    const ok = await fetch(`${url}/readyz`).then((r) => r.ok, () => false)
    if (ok) break
    await new Promise((r) => setTimeout(r, 50))
  }
  return {
    url,
    own: url,
    log,
    stop: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) return resolve()
        const t = setTimeout(() => child.kill('SIGKILL'), 5_000)
        child.once('exit', () => (clearTimeout(t), resolve()))
        child.kill('SIGTERM')
      }),
  }
}

/** The password of everybody in the demo. */
export const DEMO_PASSWORD = 'demo-password'

/** startDemo runs "make demo" without building it: ../bin/viewport-demo, on a free port. */
export async function startDemo(): Promise<Server> {
  const port = await freePort()
  let out = ''
  const child = spawn(path.resolve('../bin/viewport-demo'), ['-listen', `127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] })
  running.add(child)
  child.on('exit', () => running.delete(child))
  for (const s of [child.stdout, child.stderr]) s.on('data', (d: Buffer) => (out += d.toString()))
  for (const end = Date.now() + 20_000; !out.includes('The password of all'); ) {
    if (child.exitCode !== null || Date.now() > end) throw new Error(`the demo is not ready:\n${out}`)
    await new Promise((r) => setTimeout(r, 50))
  }
  const url = `http://localhost:${port}`
  return { url, own: url, log: () => out, stop: () => new Promise((r) => (child.once('exit', () => r()), child.kill('SIGTERM'))) }
}
