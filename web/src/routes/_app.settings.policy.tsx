import { createFileRoute } from '@tanstack/react-router'
import { PolicyPage } from '@/session/settings-pages'

export const Route = createFileRoute('/_app/settings/policy')({ component: PolicyPage })
