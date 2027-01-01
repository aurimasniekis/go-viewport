import * as React from 'react'
import { useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { useNavigation } from '@aurimasniekis/ts-x-ui/navigation'
import { announce } from '@aurimasniekis/ts-x-ui/notifications'
import { useQueryClient } from '@tanstack/react-query'
import { api, type Schemas } from '@/api'
import { sessionPath, setClosedByHand } from './address'
import { show } from './open'

/** Opens a session with the size of this window and goes there, unless the person left meanwhile. */
export function useStartSession() {
  const { navigate } = useNavigation()
  const queryClient = useQueryClient()
  // Gone when the page or the dialog that asked is closed.
  const asking = React.useRef(true)
  React.useEffect(() => {
    asking.current = true
    return () => void (asking.current = false)
  }, [])
  return useAppMutation({
    mutationFn: async ({ hidpi = true, ...body }: Omit<Schemas['SessionsStartInput'], 'width' | 'height' | 'scale'> & { hidpi?: boolean }) => {
      // The page stays while the code of the next one loads; the address does not.
      const from = location.pathname
      const density = hidpi ? window.devicePixelRatio || 1 : 1
      const s = await api.post('/sessions', { body: { ...body, width: Math.round(window.innerWidth * density), height: Math.round(window.innerHeight * density), scale: Math.round(density * 100) } })
      return { id: s.id, from }
    },
    silentErrors: true,
    forget: true, // the variables hold the password
    invalidate: [['sessions']],
    onSuccess: ({ id, from }) => {
      if (!asking.current || location.pathname !== from) {
        // Nobody would know of it, so it does not stay open.
        void api.delete('/sessions/{id}', { path: { id } }).then(
          () => {
            announce('You left before the session was open, so it was ended.', 'info')
            return queryClient.invalidateQueries({ queryKey: ['sessions'] })
          },
          () => announce('A session was started after you left and could not be ended. End it under Sessions.', 'error'),
        )
        return
      }
      setClosedByHand(false)
      show(id)
      navigate(sessionPath(id), { replace: true })
    },
  })
}
