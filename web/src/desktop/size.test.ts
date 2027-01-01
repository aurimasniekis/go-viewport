import { desktopSize, sameDesktop } from './size'

const size = (density: number, o: Parameters<typeof desktopSize>[2], phone = true) => desktopSize(390, 664, o, { density, phone })

describe('the size of the desktop', () => {
  it.each([
    // density, room, pixels for each point, text scale
    [1, '1', 1, 100],
    [1, '1.5', 1.5, 100],
    [1, '2', 2, 100],
    [1, '3', 3, 100],
    [2, '1', 2, 200],
    [2, '1.5', 2, 133],
    [2, '2', 2, 100],
    [2, '3', 3, 100],
    [3, '1', 3, 300],
    [3, '1.5', 3, 200],
    [3, '2', 3, 150],
    [3, '3', 3, 100],
  ])('on a phone of density %s with room %s', (density, room, pixels, scale) => {
    expect(size(density, { hidpi: true, phone_room: room })).toEqual({ width: 390 * pixels, height: 664 * pixels, scale })
  })

  it.each([1, 2, 3])('counts a screen of density %s as 1 without high density', (density) => {
    expect(size(density, { hidpi: false, phone_room: '1' })).toEqual({ width: 390, height: 664, scale: 100 })
    expect(size(density, { hidpi: false, phone_room: '3' })).toEqual({ width: 1170, height: 1992, scale: 100 })
  })

  it('has twice the room when nothing says otherwise', () => {
    expect(size(3, {})).toEqual({ width: 1170, height: 1992, scale: 150 })
  })

  it('never asks for text below 100 %', () => {
    expect(size(1.5, { phone_room: '3' }).scale).toBe(100)
  })

  it.each([1, 2, 3])('leaves other devices of density %s as they are', (density) => {
    for (const phone_room of ['1', '3', undefined]) {
      expect(size(density, { hidpi: true, phone_room }, false)).toEqual({ width: 390 * density, height: 664 * density, scale: 100 * density })
      expect(size(density, { hidpi: false, phone_room }, false)).toEqual({ width: 390, height: 664, scale: 100 })
    }
  })
})

describe('a change that asks for the same desktop', () => {
  const same = (name: string, before: object, after: object, density = 3, phone = true) => sameDesktop(name, 390, 664, before, { ...before, ...after }, { density, phone })

  it('is one of the room on a device that is no phone', () => {
    expect(same('phone_room', { phone_room: '2' }, { phone_room: '3' }, 2, false)).toBe(true)
  })

  it('is one of high density on a screen of density 1', () => {
    expect(same('hidpi', { hidpi: true }, { hidpi: false }, 1, false)).toBe(true)
    expect(same('hidpi', { hidpi: true }, { hidpi: false }, 2, false)).toBe(false)
  })

  it('is any of the two with a fixed size', () => {
    expect(same('phone_room', { display_mode: 'fixed', phone_room: '2' }, { phone_room: '1' })).toBe(true)
    expect(same('hidpi', { display_mode: 'fixed', hidpi: true }, { hidpi: false })).toBe(true)
  })

  it('is not one that changes only the text of a phone', () => {
    expect(same('phone_room', { phone_room: '2' }, { phone_room: '1' })).toBe(false)
  })

  it('says nothing about other options', () => {
    expect(same('audio', {}, {})).toBe(false)
  })
})
