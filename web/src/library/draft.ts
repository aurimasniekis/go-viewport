import type { ConnectionInput } from './queries'

// A form and the server write "nothing" in several ways.
const blank = (v: unknown) => (v === '' || v === false || v == null || (typeof v === 'object' && !Object.keys(v).length) ? null : v)
const text = (v: unknown) => JSON.stringify(v, (_, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x))

/** Takes mine where I changed it since base, and theirs everywhere else. */
function pick(base: object, mine: object, theirs: object, as: (v: unknown) => unknown): Record<string, unknown> {
  const [b, m, t] = [base, mine, theirs] as Record<string, unknown>[]
  return Object.fromEntries(Object.keys({ ...t, ...m }).map((k) => [k, text(as(m![k])) === text(as(b![k])) ? t![k] : m![k]]))
}

/** My changes since base, on top of theirs. An option counts by itself, and "off" is not the same as inherited. */
export function merge(base: ConnectionInput, mine: ConnectionInput, theirs: ConnectionInput): ConnectionInput {
  const options = pick(base.options ?? {}, mine.options ?? {}, theirs.options ?? {}, (v) => v ?? null)
  return { ...(pick(base, mine, theirs, blank) as ConnectionInput), options: Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) }
}

export function same(a: ConnectionInput, b: ConnectionInput): boolean {
  const plain = ({ options, ...rest }: ConnectionInput) => text([Object.entries(rest).map(([k, v]) => [k, blank(v)]).filter(([, v]) => v !== null).sort(), options ?? {}])
  return plain(a) === plain(b)
}
