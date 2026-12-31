import { retentionRules, RetentionPage } from '@aurimasniekis/ts-x-ui/storage'
import { createFileRoute } from '@tanstack/react-router'

const rules = [
  { name: 'sessions_days', label: 'Session history', description: 'Who was connected to what, and when.', suggestedDays: 180 },
  { name: 'transfers_days', label: 'File transfers', description: 'Names and sizes. The files themselves are never kept.', suggestedDays: 30 },
  ...retentionRules,
]

export const Route = createFileRoute('/_app/settings/retention')({ component: () => <RetentionPage rules={rules} /> })
