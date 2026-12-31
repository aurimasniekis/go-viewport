import * as React from 'react'
import { useAuth } from '@aurimasniekis/ts-x-ui/auth'
import { RealtimeProvider } from '@aurimasniekis/ts-x-ui/realtime'
import { createRootRoute, Outlet } from '@tanstack/react-router'
import { affected } from '@/live'
import { SessionHost } from '@/session/host'

// Part of development builds only.
const Devtools = import.meta.env.DEV ? React.lazy(() => import('@aurimasniekis/ts-x-ui/devtools')) : () => null

export const Route = createRootRoute({
  component: () => (
    <>
      <Live>
        <Outlet />
      </Live>
      <React.Suspense>
        <Devtools />
      </React.Suspense>
    </>
  ),
})

/**
 * For who is signed in: news of changes, also while a desktop covers the pages,
 * and the desktops. Signing out takes both away at once.
 */
function Live({ children }: { children: React.ReactNode }) {
  const signedIn = useAuth().status === 'signed-in'
  return (
    <RealtimeProvider affected={affected} enabled={signedIn}>
      {children}
      {signedIn && <SessionHost />}
    </RealtimeProvider>
  )
}
