import { createFileRoute } from '@tanstack/react-router'
import { DesktopPreferencesPage } from '@/session/settings-pages'

export const Route = createFileRoute('/_app/settings/desktop')({ component: DesktopPreferencesPage })
