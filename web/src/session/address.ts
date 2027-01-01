import { safeNext } from '@aurimasniekis/ts-x-ui/auth'

/**
 * A connection that is installed as an app has the scope /connect/<id>, and a
 * browser shows what is outside it as another site. So in such a window the
 * session and the sign-in have addresses below it.
 */
const KEY = 'viewport.app'

const installed = () => (navigator as { standalone?: boolean }).standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches

/**
 * The connection whose app this window is. It is what the window showed first:
 * the library's app starts at "/" and stays the library's wherever it goes.
 * Single sign-on leaves the app and comes back, so the answer is kept.
 */
export function appConnection(): string | undefined {
  let id = sessionStorage.getItem(KEY)
  if (id === null) {
    if (!installed()) return undefined
    id = /^\/connect\/([^/]+)/.exec(location.pathname)?.[1] ?? ''
    sessionStorage.setItem(KEY, id)
  }
  return id || undefined
}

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
// after a reload. A fresh start from the icon has a storage of its own.
const CLOSED = 'viewport.app.closed'
export const closedByHand = () => sessionStorage.getItem(CLOSED) !== null
export const setClosedByHand = (is: boolean) => {
  if (is && appConnection()) sessionStorage.setItem(CLOSED, '1')
  else sessionStorage.removeItem(CLOSED)
}
