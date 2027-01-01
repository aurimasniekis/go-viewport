import { safeNext } from '@aurimasniekis/ts-x-ui/auth'
import { inIosApp } from '@/install/browser'

/**
 * A connection that is installed as an app has the scope /connect/<id>, and a
 * browser shows what is outside it as another site. So in such a window the
 * session and the sign-in have addresses below it.
 */
const KEY = 'viewport.app'
const CLOSED = 'viewport.app.closed'

// A browser may refuse the storage, such as with all site data blocked. The
// memory of this document then has to do.
const memory = new Map<string, string>()
const read = (key: string) => {
  try {
    return memory.get(key) ?? sessionStorage.getItem(key)
  } catch {
    return null
  }
}
const write = (key: string, value: string) => {
  try {
    sessionStorage.setItem(key, value)
    memory.delete(key)
  } catch {
    memory.set(key, value)
  }
}
const remove = (key: string) => {
  memory.delete(key)
  try {
    sessionStorage.removeItem(key)
  } catch {
    // Nothing is kept there.
  }
}

export const installed = () => (navigator as { standalone?: boolean }).standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches

// Where a window started that an iPhone or iPad opened as an app. Only they save
// the address somebody was at: elsewhere an app starts where its manifest says,
// and a window at another address was opened by a link. Taken as this
// loads: a tab that the browser turns into an app's window later has no such start.
const START = 'viewport.app.start'

/**
 * The manifest of a connection starts its app at /connect/<id>?app=1. Except on
 * an iPhone or iPad, the mark alone tells that app from a window that a link
 * opened at the same connection, such as the library's. It is read once and
 * taken out of the address, so that no copied link has it. Single sign-on leaves
 * the app and comes back, so the answer is kept.
 *
 * Android empties the storage of a window that the system closed and brings it
 * back where it was. Only the app of a connection makes the addresses of its
 * session and its sign-in, so they count without the mark. Brought back at
 * /connect/<id>, that app cannot be told from a link, and asks.
 */
function begin() {
  const url = new URL(location.href)
  const [, id, rest] = /^\/connect\/([^/]+)(\/install|\/sign-in|\/session\/[^/]+)?$/.exec(url.pathname) ?? []
  const install = rest === '/install'
  const marked = !install && url.searchParams.get('app') === '1'
  // The mark also wins in a window that a link had opened before. Elsewhere than
  // at a connection it names none, and changes nothing.
  if (installed() && ((marked && id) || read(KEY) === null)) {
    const iphone = inIosApp()
    if (iphone) write(START, url.pathname)
    // An iPhone or iPad may have saved the address of the connection, or of its
    // install page, without the mark. This rests on iOS not opening links inside
    // of apps on the Home Screen: a window that starts there is that app.
    const own = marked || iphone || (!!rest && !install)
    write(KEY, (own ? id : undefined) ?? '')
    // A start from the app's icon is a new start: a session closed before does not hold it.
    if (marked && id) remove(CLOSED)
  }
  if (marked) {
    url.searchParams.delete('app')
    history.replaceState(history.state, '', url)
  }
}
begin()

/** The connection whose app this window is. */
export const appConnection = (): string | undefined => read(KEY) || undefined

/** Whether the app was saved with this address, and so starts at it. */
export const startedAt = (path: string) => read(START) === path

const below = (rest: string, otherwise: string) => {
  const app = appConnection()
  return app ? `/connect/${app}${rest}` : otherwise
}

/** Where closing a session leads. */
export const homePath = () => below('', '/')
export const signInPath = () => below('/sign-in', '/sign-in')
export const sessionPath = (id: string) => below(`/session/${id}`, `/session/${id}`)
/** The session an address shows, in either form. */
export const sessionIn = (path: string) => /^(?:\/connect\/[^/]+)?\/session\/([^/]+)$/.exec(path)?.[1]

/** Where the sign-in of an app continues: `next` if the app has it, else the app's start. */
export function nextInApp(next: string | undefined, home: string) {
  const to = safeNext(next, { home })
  const inside = to === home || ['/', '?', '#'].some((c) => to.startsWith(home + c))
  return inside && !to.startsWith(`${home}/sign-in`) ? to : home
}

// Somebody who closed a session in an app is not connected again at once, nor
// after a reload. A fresh start from the icon has a storage of its own, and so
// does a start with the mark (see begin).
export const closedByHand = () => read(CLOSED) !== null
export const setClosedByHand = (is: boolean) => {
  if (is && appConnection()) write(CLOSED, '1')
  else remove(CLOSED)
}
