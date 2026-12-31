import { createFileRoute } from '@tanstack/react-router'
import { SessionLimitsPage } from '@/session/settings-pages'

export const Route = createFileRoute('/_app/settings/sessions')({ component: SessionLimitsPage })
