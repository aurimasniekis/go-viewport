import type { ConnectionInput } from './queries'

// A form and the server write "nothing" in several ways.
const blank = (v: unknown) => (v === '' || v === false || v == null || (typeof v === 'object' && !Object.keys(v).length) ? null : v)
const text = (v: unknown) => JSON.stringify(v, (_, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x))

/** Takes mine where I changed it since base, and theirs everywhere else. */
function pick(base: object, mine: object, theirs: object, as: (v: unknown) => unknown): Record<string, unknown> {
  const [b, m, t] = [base, mine, theirs] as Record<string, unknown>[]
  return Object.fromEntries(Object.keys({ ...t, ...m }).map((k) => [k, text(as(m![k])) === text(as(b![k])) ? t![k] : m![k]]))
}

// The machine and its other addresses are one list to the person: merged apart,
// an address could be lost or be there twice.
const addresses = (d: Pick<ConnectionInput, 'host' | 'fallback_hosts'>) => [d.host, ...(d.fallback_hosts ?? []).filter((h) => h.trim())]

/**
 * My changes since base, on top of theirs. The addresses count together, an
 * option counts by itself, and "off" is not the same as inherited.
 */
export function merge(base: ConnectionInput, mine: ConnectionInput, theirs: ConnectionInput): ConnectionInput {
  const options = pick(base.options ?? {}, mine.options ?? {}, theirs.options ?? {}, (v) => v ?? null)
  const { host, fallback_hosts = [] } = text(addresses(mine)) === text(addresses(base)) ? theirs : mine
  return { ...(pick(base, mine, theirs, blank) as ConnectionInput), host, fallback_hosts, options: Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) }
}

/** One value for each thing that merge takes whole. */
function parts({ options, host, fallback_hosts, ...rest }: ConnectionInput): Record<string, string> {
  const values: [string, unknown][] = [
    ...Object.entries(rest).map(([k, v]): [string, unknown] => [k, blank(v)]),
    ['host', addresses({ host, fallback_hosts })],
    ...Object.entries(options ?? {}).map(([k, v]): [string, unknown] => [`options.${k}`, v]),
  ]
  return Object.fromEntries(values.map(([k, v]) => [k, text(v ?? null)]))
}

/**
 * What both changed since base, each in its own way: merge keeps mine there.
 * The names are those of the fields, "host" for all addresses and
 * "options.<name>" for an option.
 */
export function clashes(base: ConnectionInput, mine: ConnectionInput, theirs: ConnectionInput): string[] {
  const [b, m, t] = [parts(base), parts(mine), parts(theirs)]
  const unset = text(null)
  return [...new Set([...Object.keys(b), ...Object.keys(m), ...Object.keys(t)])].filter((k) => {
    const [was, here, there] = [b[k] ?? unset, m[k] ?? unset, t[k] ?? unset]
    return here !== was && there !== was && here !== there
  })
}

export function same(a: ConnectionInput, b: ConnectionInput): boolean {
  const plain = ({ options, ...rest }: ConnectionInput) => text([Object.entries(rest).map(([k, v]) => [k, blank(v)]).filter(([, v]) => v !== null).sort(), options ?? {}])
  return plain(a) === plain(b)
}
