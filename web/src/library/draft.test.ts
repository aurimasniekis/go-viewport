import { describe, expect, it } from 'vitest'
import { clashes, merge, same } from './draft'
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

describe('what both changed', () => {
  it('names the access list, and merge keeps my list whole', () => {
    const was = { ...base, access: ['role:editor', 'role:viewer'] }
    const mine = { ...was, access: ['role:editor', 'role:viewer', 'role:admin'] }
    const theirs = { ...was, access: ['role:editor'], name: 'theirs' }
    expect(clashes(was, mine, theirs)).toEqual(['access'])
    expect(merge(was, mine, theirs)).toMatchObject({ access: mine.access, name: 'theirs' })
  })
  it('takes the machine and the other addresses as one', () => {
    const was = { ...base, host: 'one', fallback_hosts: ['two'] }
    const mine = { ...was, fallback_hosts: ['two', 'three'] }
    const theirs = { ...was, host: 'two', fallback_hosts: ['one'] }
    expect(clashes(was, mine, theirs)).toEqual(['host'])
    expect(merge(was, mine, theirs)).toMatchObject({ host: 'one', fallback_hosts: ['two', 'three'] })
    // Only one side touched them: its list is taken, whole.
    expect(clashes(was, { ...was, name: 'mine' }, theirs)).toEqual([])
    expect(merge(was, { ...was, fallback_hosts: ['two', ''] }, theirs)).toMatchObject({ host: 'two', fallback_hosts: ['one'] })
  })
  it('names options, not what both changed to the same', () => {
    const mine = { ...base, name: 'same', port: 1, options: { admin_session: false } }
    const theirs = { ...base, name: 'same', options: {} }
    expect(clashes(base, mine, theirs)).toEqual(['options.admin_session'])
    expect(clashes(base, { ...base, username: '' }, { ...base, username: 'theirs' })).toEqual([])
  })
})

it('does not see a difference between the ways of writing nothing', () => {
  expect(same(base, { ...base, description: undefined, username: '', archived: false, fallback_hosts: [] })).toBe(true)
  expect(same(base, { ...base, options: { admin_session: false } })).toBe(false)
  expect(same(base, { ...base, description: 'x' })).toBe(false)
})
