import { describe, expect, it } from 'vitest'
import { merge, same } from './draft'
import type { ConnectionInput } from './queries'

const base: ConnectionInput = { name: 'pc', host: 'pc.example.com', port: 3389, tags: ['a'], options: { admin_session: true }, description: '' }

describe('merge', () => {
  it('keeps what both changed in different places', () => {
    expect(merge(base, { ...base, name: 'mine' }, { ...base, host: 'theirs.example.com', tags: ['a', 'b'] })).toMatchObject({ name: 'mine', host: 'theirs.example.com', tags: ['a', 'b'] })
  })
  it('takes mine where both changed the same', () => {
    expect(merge(base, { ...base, name: 'mine' }, { ...base, name: 'theirs' }).name).toBe('mine')
  })
  it('counts an option by itself, also one that was taken away', () => {
    expect(merge(base, { ...base, options: {} }, { ...base, options: { admin_session: true, clipboard: 'disabled' } }).options).toEqual({ clipboard: 'disabled' })
    expect(merge(base, { ...base, options: { admin_session: false } }, { ...base, options: {} }).options).toEqual({ admin_session: false })
  })
})

it('does not see a difference between the ways of writing nothing', () => {
  expect(same(base, { ...base, description: undefined, username: '', archived: false, fallback_hosts: [] })).toBe(true)
  expect(same(base, { ...base, options: { admin_session: false } })).toBe(false)
  expect(same(base, { ...base, description: 'x' })).toBe(false)
})
