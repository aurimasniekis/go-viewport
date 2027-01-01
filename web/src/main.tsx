import { createApplication } from '@aurimasniekis/ts-x-ui/application'
import { AuthProvider } from '@aurimasniekis/ts-x-ui/auth'
import { routerDefaults } from '@aurimasniekis/ts-x-ui/router'
import { createRouter, RouterProvider } from '@tanstack/react-router'
import { client, queryClient } from './api'
// Listens from the start for the browser's offer to install.
import './install/prompt'
import { Logo } from './logo'
import { routeTree } from './routeTree.gen'
import { signInPath } from './session/address'
import { useLook } from './theme'
import './index.css'

const router = createRouter({ ...routerDefaults, routeTree })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

// Read before anything navigates: an app is known by where it starts.
const loginPath = signInPath()

createApplication({
  app: { name: 'ViewPort', logo: <Logo /> },
  client,
  queryClient,
  theme: useLook,
  // The session, permissions and enabled modules, for every page.
  providers: (children) => <AuthProvider loginPath={loginPath}>{children}</AuthProvider>,
  render: () => <RouterProvider router={router} />,
}).mount()
