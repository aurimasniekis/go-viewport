import { desktopSize } from './size'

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
