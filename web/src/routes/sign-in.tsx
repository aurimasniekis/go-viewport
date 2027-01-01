import { LoginPage } from '@aurimasniekis/ts-x-ui/auth'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { Logo } from '@/logo'
import { appConnection } from '@/session/address'

export const Route = createFileRoute('/sign-in')({
  // The server sends a failed single sign-on here, from an app too.
  beforeLoad: ({ location }) => {
    const app = appConnection()
    if (app) throw redirect({ to: '/connect/$id/sign-in', params: { id: app }, search: location.search, replace: true })
  },
  component: () => <LoginPage appName="ViewPort" logo={<Logo />} />,
})
