import * as React from 'react'
import { MultiSelect } from '@aurimasniekis/ts-x-ui/inputs'
import { useCan } from '@aurimasniekis/ts-x-ui/permissions'
import { Field } from '@aurimasniekis/ts-x-ui'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/api'

/** Who sees something shared. Without permission to list people only roles can be chosen. */
export function AccessField({ value, onChange, empty, error }: { value: string[]; onChange: (v: string[]) => void; empty: string; error?: string }) {
  const may = useCan('users:manage')
  const users = useQuery({ queryKey: ['users', 'names'], queryFn: async ({ signal }) => (await api.get('/users', { signal })).items ?? [], enabled: may })
  const options = React.useMemo(() => {
    const list = [
      { value: 'role:admin', label: 'Administrators' },
      { value: 'role:editor', label: 'Editors and administrators' },
      { value: 'role:viewer', label: 'Everyone with an account' },
      ...(users.data ?? []).map((u) => ({ value: `user:${u.id}`, label: u.display_name || u.username })),
    ]
    return [...list, ...value.filter((v) => !list.some((o) => o.value === v)).map((v) => ({ value: v, label: v }))]
  }, [users.data, value])
  return (
    <Field label="Who sees it" hint={empty} error={error}>
      {(p) => <MultiSelect {...p} options={options} value={value} onValueChange={onChange} placeholder="As inherited" />}
    </Field>
  )
}
