import { describe, expect, it, vi } from 'vitest'
import { appConnection, closedByHand, nextInApp, sessionIn, setClosedByHand, startedAt } from './address'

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

it('goes on from memory when the browser refuses its storage', () => {
  const refuse = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError')
  }
  const spies = (['getItem', 'setItem', 'removeItem'] as const).map((m) => vi.spyOn(Storage.prototype, m).mockImplementation(refuse))
  vi.stubGlobal('navigator', { standalone: true })
  history.pushState(null, '', '/connect/con_1')
  try {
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
