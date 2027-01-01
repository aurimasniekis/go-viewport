import * as React from 'react'

/** What of a connection's manifest the page itself has to say. */
export interface AppManifest {
  short_name: string
  icons: { src: string; sizes: string }[]
}

export const manifestPath = (id: string) => `/api/v1/connections/${encodeURIComponent(id)}/manifest`

/**
 * While shown, the document is that of this connection's app: a browser reads
 * these tags when somebody installs the page or adds it to a Home Screen. They
 * take the place of the library's, which come back afterwards.
 */
export function useAppTags(id: string, manifest: AppManifest | undefined) {
  React.useEffect(() => {
    if (!manifest) return
    const icon = manifest.icons.find((i) => i.sizes === '180x180')
    const undo = [
      // The manifest is only for who is signed in.
      replace('link[rel="manifest"]', { rel: 'manifest', crossorigin: 'use-credentials', href: manifestPath(id) }),
      icon && replace('link[rel="apple-touch-icon"]', { rel: 'apple-touch-icon', href: icon.src }),
      replace('meta[name="apple-mobile-web-app-title"]', { name: 'apple-mobile-web-app-title', content: manifest.short_name }),
    ]
    const title = document.title
    document.title = manifest.short_name
    return () => {
      for (const u of undo) u?.()
      document.title = title
    }
  }, [id, manifest])
}

function replace(selector: string, attributes: Record<string, string>) {
  const old = document.head.querySelector(selector)
  if (!old) return undefined
  const now = document.createElement(old.tagName)
  for (const [k, v] of Object.entries(attributes)) now.setAttribute(k, v)
  old.replaceWith(now)
  return () => now.replaceWith(old)
}
