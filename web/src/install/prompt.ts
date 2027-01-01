import * as React from 'react'

// Chromium offers to install by an event that comes once, whatever page is
// shown then. It is kept for the button of the page that installs.

interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>
}

// With the manifest the document had then: the offer is for that app only.
let saved: { event: InstallPrompt; manifest: string | null } | undefined
const listeners = new Set<() => void>()

function keep(next: typeof saved) {
  saved = next
  for (const l of listeners) l()
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  keep({ event: e as InstallPrompt, manifest: document.head.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? null })
})
window.addEventListener('appinstalled', () => keep(undefined))

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/** The browser's offer for the app of this manifest, if it made one. */
export const useSavedPrompt = (manifest: string) => React.useSyncExternalStore(subscribe, () => (saved?.manifest === manifest ? saved.event : undefined))

/** Shows it. A browser takes each offer once. */
export function showPrompt(event: InstallPrompt) {
  const shown = event.prompt()
  keep(undefined)
  return shown
}
