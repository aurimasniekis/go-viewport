// The size asked of the remote machine. The start of a session and every later
// resize use the same numbers, or the desktop would change right after it opens.

/** The screen and window the size is for. */
export interface Device {
  /** Screen pixels in a point of the page. */
  density: number
  phone: boolean
}

/** The options that decide the size. */
export interface SizeOptions {
  hidpi?: boolean
  phone_room?: string
}

/** The default of the server, for a start before the options are known. */
const usualRoom = '2'

/** A phone has a finger as its main pointer and a small screen, however it is held. */
export function isPhone() {
  return window.matchMedia('(pointer: coarse)').matches && Math.min(window.screen.width, window.screen.height) < 600
}

export const device = (): Device => ({ density: window.devicePixelRatio || 1, phone: isPhone() })

/**
 * desktopSize turns a window, in points of the page, into pixels of the remote
 * desktop and the text scale in percent. A phone has room for more than its
 * screen shows: Windows cannot be used at the size of a phone.
 */
export function desktopSize(width: number, height: number, o: SizeOptions, on: Device = device()) {
  const density = (o.hidpi ?? true) ? on.density : 1
  const room = on.phone ? Number(o.phone_room ?? usualRoom) : 0
  const pixels = Math.max(density, room)
  // Never below 100: Windows has no smaller text than that.
  const scale = room ? Math.max(100, (100 * pixels) / room) : 100 * density
  return { width: Math.round(width * pixels), height: Math.round(height * pixels), scale: Math.round(scale) }
}
