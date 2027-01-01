import { useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { useNavigation } from '@aurimasniekis/ts-x-ui/navigation'
import { api, type Schemas } from '@/api'
import { sessionPath, setClosedByHand } from './address'
import { show } from './open'

/** Opens a session with the size of this window and goes there. */
export function useStartSession() {
  const { navigate } = useNavigation()
  return useAppMutation({
    mutationFn: ({ hidpi = true, ...body }: Omit<Schemas['SessionsStartInput'], 'width' | 'height' | 'scale'> & { hidpi?: boolean }) => {
      const density = hidpi ? window.devicePixelRatio || 1 : 1
      return api.post('/sessions', { body: { ...body, width: Math.round(window.innerWidth * density), height: Math.round(window.innerHeight * density), scale: Math.round(density * 100) } })
    },
    silentErrors: true,
    forget: true, // the variables hold the password
    invalidate: [['sessions']],
    onSuccess: (s) => {
      setClosedByHand(false)
      show(s.id)
      navigate(sessionPath(s.id), { replace: true })
    },
  })
}
