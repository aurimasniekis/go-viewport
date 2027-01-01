import * as React from 'react'
import { useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { api, queryClient } from '@/api'
import { favoritesQuery, type Connection } from './queries'

// Those the order does not name, such as one added elsewhere, stay at the end.
function inOrder(list: Connection[], ids: string[] | undefined): Connection[] {
  if (!ids) return list
  const at = (c: Connection) => (ids.includes(c.id) ? ids.indexOf(c.id) : ids.length)
  return [...list].sort((a, b) => at(a) - at(b))
}

/** The favorites in the order last asked for, and a way to move one by some places. */
export function useFavoriteOrder(list: Connection[]) {
  // The ref is what the next move starts from: a click may come before the
  // screen shows the one before it.
  const wanted = React.useRef<string[]>(undefined)
  const [shown, setShown] = React.useState<string[]>()
  const queue = React.useRef<Promise<unknown>>(Promise.resolve())
  const save = useAppMutation({
    // One request after the other, or an older order could arrive last.
    mutationFn: (ids: string[]) => {
      const done = queue.current.then(async () => {
        try {
          await api.put('/favorites', { body: { connection_ids: ids } })
        } finally {
          // Saved or not, the server says how it is now, once no move waits.
          if (wanted.current === ids) await queryClient.invalidateQueries({ queryKey: favoritesQuery.queryKey })
          if (wanted.current === ids) {
            wanted.current = undefined
            setShown(undefined)
          }
        }
      })
      queue.current = done.catch(() => {})
      return done
    },
  })
  const move = (id: string, by: number) => {
    const ids = inOrder(list, wanted.current).map((c) => c.id)
    const from = ids.indexOf(id)
    const to = from + by
    if (from < 0 || to < 0 || to >= ids.length) return
    ids.splice(from, 1)
    ids.splice(to, 0, id)
    wanted.current = ids
    setShown(ids)
    save.mutate(ids)
  }
  return { ordered: inOrder(list, shown), move }
}
