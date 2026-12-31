import type { RealtimeProviderProps } from '@aurimasniekis/ts-x-ui/realtime'

/**
 * Which queries a change makes stale, by the kind of thing that changed. Add a
 * line for every kind the server announces (Kinds of its module).
 */
export const affected: RealtimeProviderProps['affected'] = {
  user: [['users']],
  connection: [['connections']],
  folder: [['folders'], ['connections']],
  profile: [['profiles'], ['connections']],
  credential: [['credentials']],
  certificate: [['certificates']],
  session: [['sessions'], ['connections', 'list'], ['connections', 'favorites']],
  settings: [['settings'], ['features'], ['connections']],
  webhook: [['webhooks'], ['webhook-deliveries']],
}
