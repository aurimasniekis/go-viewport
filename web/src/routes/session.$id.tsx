import { createFileRoute } from '@tanstack/react-router'
import { SessionPage } from '@/session/page'

export const Route = createFileRoute('/session/$id')({ component: SessionPage })
