import { createFileRoute } from '@tanstack/react-router'
import { CertificatesPage } from '@/library/settings-pages'

export const Route = createFileRoute('/_app/settings/certificates')({ component: CertificatesPage })
