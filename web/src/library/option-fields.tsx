import * as React from 'react'
import { Field, Heading, Input, NativeSelect, NumberInput } from '@aurimasniekis/ts-x-ui'
import { describe, layouts, pixelLimits, presets, sourceText, withOption, type Effective, type OptionField, type OptionGroup, type Options } from './options'

export interface OptionFieldsProps {
  groups: OptionGroup[]
  /** What is set here. An option that is not set is inherited. */
  value: Options
  onChange: (value: Options) => void
  /** What the options are without this place. */
  inherited: Effective | undefined
  disabled?: boolean
  /** The headings of the groups; a tab that shows one group has its own. */
  headings?: boolean
  errors?: Record<string, string>
}

const inherit = '\u0000inherit'

/** Controls for options where each one is either set here or inherited, and then says from where. */
export function OptionFields({ groups, value, onChange, inherited, disabled, headings, errors }: OptionFieldsProps) {
  const effective = { ...inherited?.options, ...value }
  return (
    <div className="flex flex-col gap-(--space-section)">
      {groups.map((g) => (
        <section key={g.id} aria-label={g.title} className="flex flex-col gap-3">
          {headings && (
            <Heading level={3}>
              {g.title}
            </Heading>
          )}
          {g.id === 'display' && effective.display_mode === 'fixed' && !disabled && <SizePresets value={value} onChange={onChange} />}
          <div className="grid gap-(--space-form) sm:grid-cols-2">
            {g.fields
              .filter((f) => !f.when || f.when(effective))
              .map((f) => (
                <OptionControl key={f.name} field={f} value={value} onChange={onChange} inherited={inherited} disabled={disabled} error={errors?.[f.name]} />
              ))}
          </div>
        </section>
      ))}
    </div>
  )
}

function OptionControl({ field: f, value, onChange, inherited, disabled, error }: { field: OptionField; value: Options; onChange: (o: Options) => void; inherited?: Effective; disabled?: boolean; error?: string }) {
  const own = value[f.name]
  const set = (v: unknown) => onChange(withOption(value, f.name, v))
  const from = inherited?.origins[f.name]
  const fallback = inherited ? describe(f, inherited.options[f.name]) : ''
  const where = from ? ` (${sourceText(from)})` : ''
  const locked = disabled || from?.source === 'policy' || !!from?.locked
  return (
    <Field label={f.label} hint={from?.source === 'policy' ? `An administrator decides this: ${fallback}.` : from?.locked ? `Set for this connection: ${fallback}. Only somebody who may edit it can change that.` : f.hint} error={error}>
      {(p) => {
        if (f.kind === 'number')
          return <NumberInput {...p} integer unit={f.unit} min={f.min} max={f.max} disabled={locked} placeholder={fallback && `${fallback}${where}`} value={own as number | undefined} onValueChange={set} />
        if (f.kind === 'text')
          return <Input {...p} disabled={locked} spellCheck={false} autoComplete="off" placeholder={f.placeholder ?? (inherited?.options[f.name] ? `${fallback}${where}` : '')} value={(own as string | undefined) ?? ''} onChange={(e) => set(e.target.value || undefined)} />
        const choices: readonly (readonly [string, string])[] = f.kind === 'switch' ? [['true', 'On'], ['false', 'Off']] : f.kind === 'pixels' ? pixelLimits.map(([n, l]) => [String(n), l] as const) : f.choices // prettier-ignore
        const current = own === undefined ? inherit : String(own)
        return (
          <NativeSelect {...p} disabled={locked} value={current} onChange={(e) => set(read(f, e.target.value))}>
            <option value={inherit}>{`${fallback || 'Inherited'}${where}`}</option>
            {choices.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
            {current !== inherit && !choices.some(([v]) => v === current) && <option value={current}>{describe(f, own)}</option>}
          </NativeSelect>
        )
      }}
    </Field>
  )
}

function read(f: OptionField, text: string): unknown {
  if (text === inherit) return undefined
  if (f.kind === 'switch') return text === 'true'
  if (f.kind === 'pixels' || f.name === 'fps') return Number(text)
  return text
}

function SizePresets({ value, onChange }: { value: Options; onChange: (o: Options) => void }) {
  const id = React.useId()
  const now = `${value.width ?? ''}x${value.height ?? ''}`
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-meta text-secondary">
        Common sizes
      </label>
      <NativeSelect
        id={id}
        className="w-auto"
        value={presets.some(([w, h]) => now === `${w}x${h}`) ? now : ''}
        onChange={(e) => {
          const [w, h] = e.target.value.split('x').map(Number)
          if (w && h) onChange({ ...value, width: w, height: h })
        }}
      >
        <option value="">Choose…</option>
        {presets.map(([w, h]) => (
          <option key={`${w}x${h}`} value={`${w}x${h}`}>{`${w} × ${h}`}</option>
        ))}
      </NativeSelect>
    </div>
  )
}

export const layoutName = (id: string) => layouts.find(([v]) => v === id)?.[1] ?? id
