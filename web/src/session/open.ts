import * as React from 'react'

/** The sessions this window shows. They stay connected while somebody is on another page. */
let list: readonly string[] = []
const listeners = new Set<() => void>()

function set(next: readonly string[]) {
  if (next === list) return
  list = next
  for (const l of listeners) l()
}

export const show = (id: string) => set(list.includes(id) ? list : [...list, id])
export const shown = (id: string) => list.includes(id)
export const forget = (id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : list)

export const useOpened = () =>
  React.useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    () => list,
  )
