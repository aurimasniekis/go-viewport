import * as React from 'react'
import { useAuth } from '@aurimasniekis/ts-x-ui/auth'
import { createRootRoute, Outlet } from '@tanstack/react-router'
import { SessionHost } from '@/session/host'

// Part of development builds only.
const Devtools = import.meta.env.DEV ? React.lazy(() => import('@aurimasniekis/ts-x-ui/devtools')) : () => null

export const Route = createRootRoute({
  component: () => (
    <>
      <Outlet />
      <Sessions />
      <React.Suspense>
        <Devtools />
      </React.Suspense>
    </>
  ),
})

/** Only for who is signed in; signing out takes the desktops away at once. */
function Sessions() {
  const { status } = useAuth()
  return status === 'signed-in' ? <SessionHost /> : null
}
