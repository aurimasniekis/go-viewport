import { Button, Card, EmptyState, KVList } from '@aurimasniekis/ts-x-ui'
import { useClient } from '@aurimasniekis/ts-x-ui/api'
import { displayName, useAuth } from '@aurimasniekis/ts-x-ui/auth'
import { DashboardLayout, Page } from '@aurimasniekis/ts-x-ui/layouts'
import { NavLink } from '@aurimasniekis/ts-x-ui/navigation'
import { PermissionGate } from '@aurimasniekis/ts-x-ui/permissions'
import { healthQuery, HealthStatus, versionQuery } from '@aurimasniekis/ts-x-ui/settings'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Rocket } from 'lucide-react'

export const Route = createFileRoute('/_app/')({ component: Home })

/** The first page. Replace it with what the application is about. */
function Home() {
  const { me } = useAuth()
  return (
    <DashboardLayout
      header={<Page.Header title="Home" description={`Welcome, ${displayName(me)}.`} />}
      metrics={
        <>
          <PermissionGate permission="system:read">
            <ServerHealth />
          </PermissionGate>
        </>
      }
    >
      <Card title="Start here" className="lg:col-span-2">
        <EmptyState
          icon={Rocket}
          title="The application is running"
          description="Change web/src/routes/_app.index.tsx to replace this page."
          action={
            <Button asChild variant="primary">
              <NavLink to="/settings">Open settings</NavLink>
            </Button>
          }
        />
      </Card>
    </DashboardLayout>
  )
}

function ServerHealth() {
  const client = useClient()
  const health = useQuery(healthQuery(client))
  const version = useQuery(versionQuery(client))
  return (
    <Card title="Server" actions={health.data && <HealthStatus status={health.data.status} />}>
      <KVList items={[{ label: 'Version', value: version.data?.version ?? '…', mono: true }]} />
    </Card>
  )
}
