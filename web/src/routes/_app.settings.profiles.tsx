import { createFileRoute } from '@tanstack/react-router'
import { ProfilesPage } from '@/library/settings-pages'

export const Route = createFileRoute('/_app/settings/profiles')({ component: ProfilesPage })
