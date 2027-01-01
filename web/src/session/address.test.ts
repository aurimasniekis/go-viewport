import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextInApp, sessionIn } from './address'

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'

/** The module as a page has it that has just loaded `path`. */
async function load(path: string) {
  history.pushState(null, '', path)
  vi.resetModules()
  return import('./address')
}
const address = () => location.pathname + location.search + location.hash

describe('the app of a connection', () => {
  const app = (userAgent = MAC) => vi.stubGlobal('navigator', { standalone: true, userAgent })
  beforeEach(() => sessionStorage.clear())
  afterEach(() => {
    vi.unstubAllGlobals()
    history.pushState(null, '', '/')
  })

  it('is known by the mark in its start address, which then goes', async () => {
    app()
    const a = await load('/connect/con_1?app=1')
    expect(a.appConnection()).toBe('con_1')
    expect(address()).toBe('/connect/con_1')
    // A reload, or the way back from the sign-in, has no mark any more.
    for (const path of ['/connect/con_1', '/connect/con_1/session/ses_1', '/sign-in?sso_error=denied', '/?app=1', '/connect/con_2'])
      expect((await load(path)).appConnection(), path).toBe('con_1')
    expect((await load('/connect/con_2?app=1')).appConnection()).toBe('con_2')
  })

  it('is known in a window that a browser says is one of its own', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)' }))
    expect((await load('/connect/con_1?app=1')).appConnection()).toBe('con_1')
  })

  it.each(['/', '/?app=1', '/connect/con_1', '/connect/con_1?app=0', '/connect/con_1/install', '/connect/con_1/install?app=1'])(
    'is not a window that a link opened at %s, also after a reload, until it is started with the mark',
    async (path) => {
      app()
      expect((await load(path)).appConnection()).toBeUndefined()
      expect((await load('/connect/con_1')).appConnection()).toBeUndefined()
      expect((await load('/connect/con_1?app=1')).appConnection()).toBe('con_1')
    },
  )

  // Android brings back a window that the system closed with its storage empty.
  it.each(['/connect/con_1/session/ses_1', '/connect/con_1/sign-in?next=%2Fconnect%2Fcon_1'])('is known again by %s, which only it makes', async (path) => {
    app(ANDROID)
    const a = await load(path)
    expect(a.appConnection()).toBe('con_1')
    expect(a.homePath()).toBe('/connect/con_1')
  })

  it.each(['/', '/connect/con_1', '/session/ses_1'])('leaves the addresses of session and sign-in unmade in a window opened at %s', async (path) => {
    app(ANDROID)
    const a = await load(path)
    expect(a.sessionPath('ses_1')).toBe('/session/ses_1')
    expect(a.signInPath()).toBe('/sign-in')
  })

  it.each(['/connect/con_1/session/ses_1', '/connect/con_1/sign-in'])('is not a tab at %s', async (path) => {
    expect((await load(path)).appConnection()).toBeUndefined()
  })

  it('is not a tab, whose address loses the mark and nothing else', async () => {
    const a = await load('/connect/con_1?x=2&app=1#y')
    expect(a.appConnection()).toBeUndefined()
    expect(address()).toBe('/connect/con_1?x=2#y')
    expect(sessionStorage.length).toBe(0)
  })

  it('is that of an iPhone app that was saved with the plain address', async () => {
    app(IPHONE)
    expect((await load('/connect/con_1')).appConnection()).toBe('con_1')
    expect((await load('/connect/con_1/session/ses_1')).appConnection()).toBe('con_1')
  })

  it.each([
    ['a Mac', () => app(MAC)],
    ['Android', () => {
      vi.stubGlobal('navigator', { userAgent: ANDROID })
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)' }))
    }],
  ])('needs the mark on %s', async (_, device) => {
    device()
    expect((await load('/connect/con_1')).appConnection()).toBeUndefined()
  })

  it('stays the library on an iPhone that reloads on the page of a connection', async () => {
    app(IPHONE)
    expect((await load('/')).appConnection()).toBeUndefined()
    expect((await load('/connect/con_1')).appConnection()).toBeUndefined()
  })

  it('is that of an iPhone app that was saved with the install address', async () => {
    app(IPHONE)
    const a = await load('/connect/con_1/install')
    expect(a.appConnection()).toBe('con_1')
    expect(a.startedAt('/connect/con_1/install')).toBe(true)
    expect((await load('/connect/con_1')).appConnection()).toBe('con_1')
  })
})

describe('where the sign-in of an app continues', () => {
  const home = '/connect/con_1'

  it.each([home, `${home}/session/ses_1`, `${home}?x=1`])('keeps %s', (next) => {
    expect(nextInApp(next, home)).toBe(next)
  })

  it.each([
    undefined,
    '',
    'https://other.example.com/connect/con_1',
    '//other.example.com/connect/con_1',
    '/\\other.example.com',
    'javascript:alert(1)',
    '/',
    '/session/ses_1',
    '/connect/con_10',
    `${home}/../../settings`,
    `${home}/%2e%2e/con_2`,
    `${home}/sign-in`,
  ])('starts the app instead of %s', (next) => {
    expect(nextInApp(next, home)).toBe(home)
  })
})

it('reads the session from both forms of its address', () => {
  expect(sessionIn('/session/ses_1')).toBe('ses_1')
  expect(sessionIn('/connect/con_1/session/ses_1')).toBe('ses_1')
  expect(sessionIn('/connect/con_1')).toBeUndefined()
  expect(sessionIn('/sessions')).toBeUndefined()
})

it('a start from the app\'s icon is not closed by hand any more', async () => {
  vi.resetModules()
  sessionStorage.setItem('viewport.app', 'con_1')
  sessionStorage.setItem('viewport.app.closed', '1')
  vi.stubGlobal('navigator', { standalone: true, userAgent: IPHONE_UA })
  history.pushState(null, '', '/connect/con_1?app=1')
  try {
    const fresh = await import('./address')
    expect(fresh.closedByHand()).toBe(false)
    expect(sessionStorage.getItem('viewport.app.closed')).toBeNull()
  } finally {
    vi.unstubAllGlobals()
    sessionStorage.clear()
    history.pushState(null, '', '/')
  }
})

it('goes on from memory when the browser refuses its storage', async () => {
  const refuse = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError')
  }
  const spies = (['getItem', 'setItem', 'removeItem'] as const).map((m) => vi.spyOn(Storage.prototype, m).mockImplementation(refuse))
  vi.stubGlobal('navigator', { standalone: true })
  try {
    const { appConnection, closedByHand, setClosedByHand, startedAt } = await load('/connect/con_1?app=1')
    expect(appConnection()).toBe('con_1')
    // Remembered, wherever the window has gone since.
    history.pushState(null, '', '/settings')
    expect(appConnection()).toBe('con_1')
    setClosedByHand(true)
    expect(closedByHand()).toBe(true)
    setClosedByHand(false)
    expect(closedByHand()).toBe(false)
    expect(startedAt('/connect/con_1')).toBe(false)
  } finally {
    for (const s of spies) s.mockRestore()
    vi.unstubAllGlobals()
    history.pushState(null, '', '/')
  }
})
