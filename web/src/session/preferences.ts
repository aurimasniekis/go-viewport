import { createPreferences } from '@aurimasniekis/ts-x-ui/preferences'
import { defaultGestures, type Gestures } from '@/desktop/touch'

export const tools = ['library', 'sessions', 'keys', 'keyboard', 'clipboard', 'files', 'sound', 'fullscreen', 'statistics', 'settings', 'disconnect'] as const
export type Tool = (typeof tools)[number]

export interface SessionPreferences {
  gestures: Gestures
  volume: number
  muted: boolean
  /** The buttons of the toolbar in order; those left out are in none. */
  toolbar: Tool[]
  /** Where on its edge the toolbar is, from 0 to 1. */
  at: number
  pinned: boolean
}

/** What belongs to this device and not to the connection. It stays in the browser. */
export const preferences = createPreferences<SessionPreferences>({ key: 'viewport.session', version: 1, defaults: { gestures: defaultGestures, volume: 1, muted: false, toolbar: [...tools], at: 0.5, pinned: false } })
