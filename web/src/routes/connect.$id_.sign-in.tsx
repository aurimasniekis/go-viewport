import { LoginPage } from '@aurimasniekis/ts-x-ui/auth'
import { createFileRoute } from '@tanstack/react-router'
import { Logo } from '@/logo'
import { nextInApp } from '@/session/address'

/** Sign-in inside the app of a connection. It leads nowhere outside it. */
export const Route = createFileRoute('/connect/$id_/sign-in')({ component: SignIn })

function SignIn() {
  const home = `/connect/${Route.useParams().id}`
  const next = nextInApp(new URLSearchParams(window.location.search).get('next') ?? undefined, home)
  return <LoginPage appName="ViewPort" logo={<Logo />} next={next} securityPath={home} />
}
