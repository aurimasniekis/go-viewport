import { describe, expect, it } from 'vitest'
import { Keyboard, keysFor, scancodes } from './keys'

function board(options: Partial<Keyboard['options']> = {}) {
  const sent: string[] = []
  const name = (c: number) => Object.keys(scancodes).find((k) => scancodes[k] === c)
  const k = new Keyboard({
    key: (down, code) => sent.push(`${down ? '+' : '-'}${name(code)}`),
    unicode: (down, c) => down && sent.push(`"${c}"`),
    locks: (f) => sent.push(`locks ${f}`),
    missing: (c) => sent.push(`missing ${c}`),
  })
  Object.assign(k.options, options)
  const on = (code: string, key: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'metaKey', boolean>> & { graph?: boolean } = {}) =>
    ({ code, key, ctrlKey: false, altKey: false, metaKey: false, repeat: false, ...mods, getModifierState: (n: string) => n === 'AltGraph' && !!mods.graph }) // prettier-ignore
  const take = () => sent.splice(0).filter((s) => !s.startsWith('locks'))
  return { k, on, take }
}

describe('keys', () => {
  it('sends positions, whatever the layout writes', () => {
    const { k, on, take } = board()
    k.press(on('Digit1', 'ą'))
    k.release(on('Digit1', 'ą'))
    expect(take()).toEqual(['+Digit1', '-Digit1'])
  })
  it('sends characters in text mode, but keeps shortcuts', () => {
    const { k, on, take } = board({ mode: 'text' })
    k.press(on('Digit1', 'ą'))
    k.press(on('KeyC', 'c', { ctrlKey: true }))
    expect(take()).toEqual(['"ą"', '+KeyC'])
  })
  it('lifts Control and Alt for a character of AltGr', () => {
    const { k, on, take } = board({ mode: 'text' })
    k.press(on('ControlLeft', 'Control', { ctrlKey: true }))
    k.press(on('AltRight', 'AltGraph', { ctrlKey: true, altKey: true, graph: true }))
    k.press(on('KeyE', '€', { ctrlKey: true, altKey: true, graph: true }))
    expect(take()).toEqual(['+ControlLeft', '+AltRight', '-ControlLeft', '-AltRight', '"€"'])
  })
  it('makes Command the Control key and lets go of keys macOS forgets', () => {
    const { k, on, take } = board({ mac: true })
    k.press(on('MetaLeft', 'Meta', { metaKey: true }))
    k.press(on('KeyC', 'c', { metaKey: true }))
    k.release(on('MetaLeft', 'Meta'))
    expect(take()).toEqual(['+ControlLeft', '+KeyC', '-KeyC', '-ControlLeft'])
  })
  it('holds a modifier of the bar for one key, or until it is pressed again', () => {
    const { k, take } = board()
    k.toggle('ControlLeft')
    k.type('c')
    expect(take()).toEqual(['+ControlLeft', '+KeyC', '-KeyC', '-ControlLeft'])
    k.toggle('ControlLeft')
    k.toggle('ControlLeft')
    k.type('c')
    k.type('v')
    k.toggle('ControlLeft')
    expect(take()).toEqual(['+ControlLeft', '+KeyC', '-KeyC', '+KeyV', '-KeyV', '-ControlLeft'])
  })
  it('writes with keys where the machine takes no characters', () => {
    const { k, take } = board({ keysOnly: true })
    k.type('A#ą\n')
    expect(take()).toEqual(['+ShiftLeft', '+KeyA', '-KeyA', '-ShiftLeft', '+ShiftLeft', '+Digit3', '-Digit3', '-ShiftLeft', 'missing ą', '+Enter', '-Enter'])
  })
  it('knows the Lithuanian layout', () => {
    const lt = '0x00000427'
    expect(keysFor('ž', lt)).toEqual(['Equal'])
    expect(keysFor('Ė', lt)).toEqual(['ShiftLeft', 'Digit4'])
    expect(keysFor('1', lt)).toEqual(['AltRight', 'Digit1'])
    expect(keysFor('!', lt)).toEqual(['AltRight', 'ShiftLeft', 'Digit1'])
    expect(keysFor('9', lt)).toEqual(['Digit9'])
    expect(keysFor('1', '')).toEqual(['Digit1'])
    expect(keysFor('ą', '')).toBeUndefined()
  })
})
