import { Badge } from '@aurimasniekis/ts-x-ui'
import type { Session } from '@/library/queries'
import { endText } from './problems'

const names: Record<Session['state'], [string, 'neutral' | 'info' | 'success' | 'warning' | 'danger']> = {
  created: ['Starting', 'info'],
  authorizing: ['Starting', 'info'],
  connecting: ['Connecting', 'info'],
  connected: ['Connected', 'success'],
  detached: ['In the background', 'warning'],
  reconnecting: ['Reconnecting', 'warning'],
  disconnected: ['Disconnected', 'neutral'],
  failed: ['Failed', 'danger'],
  expired: ['Expired', 'neutral'],
}

export function SessionState({ session: s }: { session: Session }) {
  const [text, tone] = names[s.state]
  return (
    <Badge tone={tone} title={s.end_reason ? endText(s) : undefined}>
      {text}
    </Badge>
  )
}
