import { describe, expect, it } from 'vitest'
import { nextInApp, sessionIn } from './address'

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
