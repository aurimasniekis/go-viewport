import { describe, expect, it } from 'vitest'
import type { Session, State } from '@/desktop/client'
import { problemText, progressText } from './problems'

const connecting = (session: Partial<Session>) => progressText({ link: 'open', session: { state: 'connecting', ...session } } as State)

describe('a connection with several addresses', () => {
  const hosts = ['a.example.com', 'b.example.com']

  it('says which address is tried', () => {
    expect(connecting({ host: 'a.example.com' })).toBe('Connecting to a.example.com…')
    expect(connecting({ host: 'a.example.com', hosts })).toBe('Connecting to a.example.com (1 of 2)…')
    expect(connecting({ host: 'b.example.com', hosts })).toBe('Trying the next address: b.example.com (2 of 2)…')
    // After it was connected once, the address that worked comes first.
    expect(connecting({ host: 'b.example.com', hosts, connected_at: '2027-01-01T00:00:00Z' })).toBe('Connecting to b.example.com (2 of 2)…')
  })

  it('says what to do when none can be used', () => {
    expect(problemText('dns', true)[1]).toMatch(/check the addresses of the connection/)
    expect(problemText('dns')[0]).toBe('The name of the machine was not found')
    expect(problemText('certificate', true)[0]).toBe('The certificate is not trusted')
  })
})
