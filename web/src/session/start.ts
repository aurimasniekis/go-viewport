import * as React from 'react'
import { ApiError, useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { useNavigation } from '@aurimasniekis/ts-x-ui/navigation'
import { announce } from '@aurimasniekis/ts-x-ui/notifications'
import { useQueryClient } from '@tanstack/react-query'
import { api, type Schemas } from '@/api'
import { appConnection, sessionIn, sessionPath, setClosedByHand } from './address'
import { show, shown } from './open'

/**
 * Opens a session with the size of this window and goes there, unless the person
 * left meanwhile. `onLeft` tells the page that asked, which may still be there,
 * that it does not get the session of its newest start.
 */
export function useStartSession(onLeft?: () => void) {
  const { navigate } = useNavigation()
  const queryClient = useQueryClient()
  // Gone when the page or the dialog that asked is closed.
  const asking = React.useRef(true)
  const starts = React.useRef(0)
  React.useEffect(() => {
    asking.current = true
    return () => void (asking.current = false)
  }, [])
  return useAppMutation({
    mutationFn: async ({ hidpi = true, ...body }: Omit<Schemas['SessionsStartInput'], 'width' | 'height' | 'scale'> & { hidpi?: boolean }) => {
      // The page stays while the code of the next one loads; the address does not.
      const from = location.pathname
      const nth = ++starts.current
      const density = hidpi ? window.devicePixelRatio || 1 : 1
      const s = await api.post('/sessions', { body: { ...body, width: Math.round(window.innerWidth * density), height: Math.round(window.innerHeight * density), scale: Math.round(density * 100) } })
      return { id: s.id, from, nth }
    },
    silentErrors: true,
    forget: true, // the variables hold the password
    invalidate: [['sessions']],
    onSuccess: ({ id, from, nth }) => {
      // The page offers a session as soon as it is there, before this runs.
      const taken = () => sessionIn(location.pathname) === id || shown(id)
      const left = !asking.current || location.pathname !== from
      if (taken() || left) {
        // At once, so that a tap from here on starts anew. A newer start is left alone.
        if (nth === starts.current) onLeft?.()
        if (taken()) return
        const ended = () => {
          announce('You left before the session was open, so it was ended.', 'info')
          return queryClient.invalidateQueries({ queryKey: ['sessions'] })
        }
        // Nobody would know of it, so it does not stay open. The list of sessions
        // here may be old, so the server says whether another window shows it.
        void api
          .get('/sessions/{id}', { path: { id } })
          .then(async (s) => {
            // Somebody may also have gone to it while the server was asked.
            if (s.attached || taken()) return
            await api.delete('/sessions/{id}', { path: { id } })
            await ended()
          })
          // A session that could not be asked about may be in use. It stays, and
          // the server ends it by itself if no browser shows it.
          .catch((e: unknown) => {
            const status = e instanceof ApiError ? e.status : 0
            if (status === 404) return ended()
            // After a sign-out there is nobody to tell.
            if (status === 401) return
            // The app of a connection has no page that lists sessions.
            announce(`A session was started after you left and could not be ended. ${appConnection() ? 'Open this app again to go back to it.' : 'End it under Sessions.'}`, 'error')
          })
        return
      }
      setClosedByHand(false)
      show(id)
      navigate(sessionPath(id), { replace: true })
    },
  })
}
