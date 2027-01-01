import * as React from 'react'
import { Button, Card, Notice, Text } from '@aurimasniekis/ts-x-ui'
import { errorMessage, useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { SectionForm, SettingsField, SettingsFields, SettingsLinesField, SettingsNumberField, SettingsPage, SettingsSection, SettingsSelectField, SettingsSwitchField, useSettings, toLines } from '@aurimasniekis/ts-x-ui/settings'
import { NativeSelect, Textarea } from '@aurimasniekis/ts-x-ui'
import { useQuery } from '@tanstack/react-query'
import { api, type Schemas } from '@/api'
import { InstallApp } from '@/install/install-app'
import { OptionFields } from '@/library/option-fields'
import { groupsOf, optionGroups, personal, pixelLimits, type Options } from '@/library/options'
import { inheritedQuery, myOptionsQuery } from '@/library/queries'
import { DevicePart } from './panel'

const Switches = ({ children }: { children: React.ReactNode }) => <div className="flex flex-col gap-4 pt-3">{children}</div>

/** Which machines may be reached at all. */
export function NetworkPage() {
  const settings = useSettings<Schemas['DestinationValues']>('destinations')
  return (
    <SettingsPage title="Network" description="Which machines ViewPort may connect to. It checks the address a name leads to, and connects to exactly that one.">
      <SectionForm settings={settings} noun="The network settings">
        <SettingsSection title="Machines">
          <SettingsFields>
            <SettingsLinesField name="allowed_hosts" label="Allowed names" hint="One per line, such as *.example.com. Empty: every name the networks allow." />
            <SettingsLinesField name="denied_hosts" label="Refused names" hint="These win over the allowed ones." />
            <SettingsLinesField name="allowed_networks" label="Allowed networks" hint="Such as 10.0.0.0/8. Empty: every network." />
            <SettingsLinesField name="denied_networks" label="Refused networks" hint="Link-local addresses are refused in any case." />
            <SettingsField<number[] | null> name="allowed_ports" label="Allowed ports" hint="Empty: every port.">
              {({ value, set, props, locked }) => <Ports value={value ?? []} set={set} props={props} locked={locked} />}
            </SettingsField>
          </SettingsFields>
          <Switches>
          <SettingsSwitchField name="allow_loopback" label="Allow the server itself" hint="Addresses such as 127.0.0.1. In a container that is the container." />
          <SettingsSwitchField name="quick_connect" label="Quick connect" hint="People with the permission may connect to an address that is not in the library." />
          </Switches>
        </SettingsSection>
      </SectionForm>
    </SettingsPage>
  )
}

function Ports({ value, set, props, locked }: { value: number[]; set: (v: number[]) => void; props: object; locked: boolean }) {
  const [text, setText] = React.useState(value.join('\n'))
  return (
    <Textarea
      {...props}
      mono
      minRows={2}
      readOnly={locked}
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        set(toLines(e.target.value).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 65536))
      }}
    />
  )
}

/** Limits of sessions, and how long they go on alone. */
export function SessionLimitsPage() {
  const settings = useSettings<Schemas['SessionsLimits']>('sessions')
  return (
    <SettingsPage title="Sessions" description="How many sessions there may be, how long they last and what they may move.">
      <SectionForm settings={settings} noun="The session settings">
        <SettingsSection title="Number">
          <SettingsFields columns={3}>
            <SettingsNumberField name="max_sessions" label="At the same time" />
            <SettingsNumberField name="max_per_user" label="For each person" />
            <SettingsNumberField name="max_per_host" label="To each machine" empty={0} placeholder="No limit" />
          </SettingsFields>
        </SettingsSection>
        <SettingsSection title="Duration">
          <SettingsFields>
            <SettingsNumberField name="detach_seconds" label="Without a browser" unit="s" hint="How long a session goes on after the page was closed or the line broke." />
            <SettingsNumberField name="idle_minutes" label="Without keyboard or mouse" unit="min" empty={0} placeholder="No limit" />
            <SettingsNumberField name="max_hours" label="In any case" unit="h" empty={0} placeholder="No limit" />
            <SettingsNumberField name="reconnect_attempts" label="Tries to reconnect" hint="After the line to the machine broke." />
          </SettingsFields>
        </SettingsSection>
        <SettingsSection title="Clipboard and files">
          <SettingsFields>
            <SettingsNumberField name="clipboard_kib" label="Largest clipboard text" unit="KiB" />
            <SettingsNumberField name="file_mib" label="Largest file" unit="MiB" />
            <SettingsNumberField name="session_files_mib" label="Uploads a session may hold" unit="MiB" />
            <SettingsNumberField name="transfers" label="Downloads at the same time" />
          </SettingsFields>
        </SettingsSection>
      </SectionForm>
    </SettingsPage>
  )
}

/** What no connection, profile or person can change. */
export function PolicyPage() {
  const settings = useSettings<Schemas['OptionsPolicy']>('policy')
  const choices = (name: string) => {
    const f = optionGroups.flatMap((g) => g.fields).find((x) => x.name === name)
    return f?.kind === 'choice' ? f.choices.map(([value, label]) => ({ value, label })) : []
  }
  return (
    <SettingsPage title="Policy" description="The most any session may do. No connection, profile or person can go beyond it. Open sessions follow within seconds.">
      <SectionForm settings={settings} noun="The policy" invalidate={[['connections']]}>
        <SettingsSection title="Data">
          <SettingsFields>
            <SettingsSelectField name="clipboard" label="Clipboard text" options={choices('clipboard')} />
            <SettingsSelectField name="files" label="Files" options={choices('files')} />
          </SettingsFields>
          <Switches>
            <SettingsSwitchField name="audio" label="Sound in the browser" />
          </Switches>
        </SettingsSection>
        <SettingsSection title="Safety">
          <Switches>
          <SettingsSwitchField name="require_nla" label="Require network level authentication everywhere" hint="Machines without it, such as many xrdp servers, can then not be used." />
          <SettingsSwitchField name="pinned_only" label="Accept only trusted certificates everywhere" />
          </Switches>
        </SettingsSection>
        <SettingsSection title="Load">
          <SettingsFields>
            <SettingsField<number> name="max_pixels" label="Largest desktop">
              {({ value, set, props, locked }) => (
                <NativeSelect {...props} disabled={locked} value={String(value)} onChange={(e) => set(Number(e.target.value))}>
                  {pixelLimits.map(([n, l]) => (
                    <option key={n} value={n}>
                      {l}
                    </option>
                  ))}
                  {!pixelLimits.some(([n]) => n === value) && <option value={String(value)}>{`${(value / 1e6).toFixed(1)} megapixels`}</option>}
                </NativeSelect>
              )}
            </SettingsField>
            <SettingsNumberField name="max_fps" label="Frames per second" empty={0} placeholder="No limit" />
          </SettingsFields>
        </SettingsSection>
      </SectionForm>
    </SettingsPage>
  )
}

/** What somebody prefers for every connection, and on this device. */
export function DesktopPreferencesPage() {
  const mine = useQuery(myOptionsQuery)
  const inherited = useQuery(inheritedQuery())
  const save = useAppMutation({ mutationFn: (body: Options) => api.put('/me/options', { body }), invalidate: [['my-options'], ['connections']], silentErrors: true })
  // Shown at once; the server's answer replaces it.
  const value = save.isPending ? save.variables : (mine.data ?? {})
  return (
    <SettingsPage title="Remote desktop" description="Your preferences for every connection. They win over those of the connection, and are saved at once.">
      {save.isError && <Notice tone="danger">{errorMessage(save.error)}</Notice>}
      {mine.data && <OptionFields headings groups={groupsOf(['display', 'quality', 'input', 'touch', 'toolbar'], personal)} value={value} onChange={(v) => save.mutate(v)} inherited={inherited.data} />}
      {mine.data && Object.keys(value).length > 0 && (
        <Button className="self-start" onClick={() => save.mutate({})}>
          Prefer nothing
        </Button>
      )}
      <Card title="Install ViewPort">
        <InstallApp library name="ViewPort" icon="/icons/apple-touch-icon.png" manifest="/manifest.webmanifest" />
      </Card>
      <Card title="This device">
        <Text tone="muted" className="mb-4">
          Kept in this browser only.
        </Text>
        <DevicePart />
      </Card>
    </SettingsPage>
  )
}
