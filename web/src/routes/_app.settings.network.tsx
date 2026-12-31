import { createFileRoute } from '@tanstack/react-router'
import { NetworkPage } from '@/session/settings-pages'

export const Route = createFileRoute('/_app/settings/network')({ component: NetworkPage })
