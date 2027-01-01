import { createFileRoute } from '@tanstack/react-router'
import { SessionPage } from '@/session/page'

/** The address of a session in the app of a connection. */
export const Route = createFileRoute('/connect/$id_/session/$session')({ component: SessionPage })
