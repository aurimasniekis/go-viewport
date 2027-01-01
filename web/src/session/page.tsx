import { AuthGuard } from '@aurimasniekis/ts-x-ui/auth'

// The desktop itself is drawn by SessionHost in the root, which outlives this page.
export const SessionPage = () => (
  <AuthGuard permission="connections:connect">
    <div className="min-h-dvh bg-[#0a0a0a]" />
  </AuthGuard>
)
