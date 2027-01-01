import type { Schemas } from '@/api'

export type Options = Schemas['Options']
export type Effective = Schemas['OptionsEffective']
export type OptionName = keyof Options

interface Base {
  name: OptionName
  label: string
  hint?: string
  /** Shown only when another option has this value. */
  when?: (o: Options) => boolean
}
export type OptionField = Base &
  (
    | { kind: 'choice'; choices: readonly [value: string, label: string][] }
    | { kind: 'switch' }
    | { kind: 'number'; unit?: string; min: number; max: number }
    | { kind: 'text'; placeholder?: string }
    | { kind: 'pixels' }
  )

export interface OptionGroup {
  id: string
  title: string
  fields: OptionField[]
}

/** Keyboard layouts by their Windows ID. "" leaves it to the remote machine. */
export const layouts: [string, string][] = [
  ['', "The remote machine's own"],
  ['0x00000409', 'English (United States)'], ['0x00000809', 'English (United Kingdom)'], ['0x00020409', 'English (US, International)'],
  ['0x00000427', 'Lithuanian'], ['0x00010427', 'Lithuanian IBM'], ['0x00020427', 'Lithuanian Standard'],
  ['0x00000426', 'Latvian'], ['0x00000425', 'Estonian'], ['0x00000415', 'Polish (Programmers)'], ['0x00000407', 'German'], ['0x00000807', 'German (Switzerland)'],
  ['0x0000040c', 'French'], ['0x0000080c', 'French (Belgium)'], ['0x0000040a', 'Spanish'], ['0x00000410', 'Italian'], ['0x00000816', 'Portuguese'], ['0x00000416', 'Portuguese (Brazil)'],
  ['0x00000413', 'Dutch'], ['0x00000406', 'Danish'], ['0x00000414', 'Norwegian'], ['0x0000041d', 'Swedish'], ['0x0000040b', 'Finnish'],
  ['0x00000405', 'Czech'], ['0x0000041b', 'Slovak'], ['0x0000040e', 'Hungarian'], ['0x00000418', 'Romanian'], ['0x0000041f', 'Turkish Q'], ['0x00000422', 'Ukrainian'], ['0x00000419', 'Russian'], ['0x00000411', 'Japanese'], ['0x00000412', 'Korean'],
] // prettier-ignore

export const presets: [number, number, string?][] = [
  [1024, 768], [1280, 720], [1280, 800], [1366, 768], [1440, 900], [1600, 900], [1680, 1050], [1920, 1080], [1920, 1200], [2560, 1080], [2560, 1440], [2560, 1600], [3440, 1440], [3840, 2160],
] // prettier-ignore

const custom = (o: Options) => o.quality === 'custom'
const fixed = (o: Options) => o.display_mode === 'fixed'

/** Every option there is, once. The editor, profiles, folders, preferences and the panel of a session are made from it. */
export const optionGroups: OptionGroup[] = [
  {
    id: 'display',
    title: 'Display',
    fields: [
      { name: 'display_mode', label: 'Size of the desktop', kind: 'choice', choices: [['dynamic', 'Follows the window'], ['fixed', 'Fixed']], hint: 'A server that cannot change its size keeps the first one; the picture is scaled then.' },
      { name: 'width', label: 'Width', kind: 'number', unit: 'px', min: 640, max: 7680, when: fixed },
      { name: 'height', label: 'Height', kind: 'number', unit: 'px', min: 480, max: 4320, when: fixed },
      { name: 'scaling', label: 'Scaling', kind: 'choice', choices: [['fit', 'Fit to the window'], ['actual', 'Actual size'], ['fit_width', 'Fit to the width'], ['fit_height', 'Fit to the height']] },
      { name: 'hidpi', label: 'Sharp on high-density screens', kind: 'switch', hint: 'Uses every pixel of the screen. It needs more bandwidth.' },
      { name: 'phone_room', label: 'Room on a phone', kind: 'choice', choices: [['1', '1x (as the screen)'], ['1.5', '1.5x'], ['2', '2x'], ['3', '3x']], hint: 'A phone gets a desktop this much larger than its screen. Pinch to zoom in. Tablets and computers are not affected.', when: (o) => !fixed(o) },
      { name: 'max_pixels', label: 'Largest desktop', kind: 'pixels', hint: 'A larger window gets a scaled picture.' },
    ],
  },
  {
    id: 'quality',
    title: 'Quality',
    fields: [
      { name: 'quality', label: 'Picture quality', kind: 'choice', choices: [['automatic', 'Automatic'], ['low_bandwidth', 'Low bandwidth'], ['balanced', 'Balanced'], ['high', 'High'], ['maximum', 'Maximum (exact)'], ['mobile', 'Mobile'], ['custom', 'Custom']] },
      { name: 'fps', label: 'Frames per second at most', kind: 'choice', choices: [['10', '10'], ['15', '15'], ['20', '20'], ['24', '24'], ['30', '30'], ['45', '45'], ['60', '60'], ['0', 'No limit']], when: custom },
      { name: 'detail', label: 'Detail of pictures', kind: 'number', unit: '%', min: 10, max: 100, hint: '100 is exact.', when: custom },
      { name: 'wallpaper', label: 'Wallpaper', kind: 'switch' },
      { name: 'themes', label: 'Themes', kind: 'switch' },
      { name: 'animations', label: 'Animations', kind: 'switch' },
      { name: 'window_drag', label: 'Contents of moving windows', kind: 'switch' },
      { name: 'font_smoothing', label: 'Font smoothing', kind: 'switch' },
      { name: 'composition', label: 'Desktop composition', kind: 'switch' },
    ],
  },
  {
    id: 'input',
    title: 'Keyboard & mouse',
    fields: [
      { name: 'keyboard_layout', label: 'Keyboard layout', kind: 'choice', choices: layouts },
      { name: 'keyboard_mode', label: 'Keys are sent as', kind: 'choice', choices: [['physical', 'Positions'], ['text', 'Characters']], hint: 'Positions suit programs and shortcuts. Characters suit writing with another layout than the remote one.' },
      { name: 'command_key', label: 'Command key of a Mac', kind: 'choice', choices: [['control', 'Control'], ['windows', 'Windows key']] },
      { name: 'release_on_blur', label: 'Release keys when the window loses the focus', kind: 'switch' },
      { name: 'scroll_speed', label: 'Scrolling speed', kind: 'number', unit: '%', min: 25, max: 400 },
      { name: 'natural_scroll', label: 'Reverse the wheel', kind: 'switch' },
      { name: 'view_only', label: 'View only', kind: 'switch', hint: 'Sends no keys, clicks or touches.' },
    ],
  },
  {
    id: 'touch',
    title: 'Touch',
    fields: [
      { name: 'touch_mode', label: 'A finger is', kind: 'choice', choices: [['touchpad', 'A touchpad'], ['direct', 'The pointer itself']] },
      { name: 'pointer_speed', label: 'Pointer speed', kind: 'number', unit: '%', min: 25, max: 400 },
    ],
  },
  {
    id: 'clipboard',
    title: 'Clipboard',
    fields: [{ name: 'clipboard', label: 'Clipboard text', kind: 'choice', choices: [['bidirectional', 'Both directions'], ['local_to_remote', 'Only to the remote machine'], ['remote_to_local', 'Only from the remote machine'], ['disabled', 'Off']] }],
  },
  {
    id: 'files',
    title: 'Files',
    fields: [{ name: 'files', label: 'Files', kind: 'choice', choices: [['bidirectional', 'Both directions'], ['upload_only', 'Only to the remote machine'], ['download_only', 'Only from the remote machine'], ['disabled', 'Off']] }],
  },
  {
    id: 'audio',
    title: 'Audio',
    fields: [{ name: 'audio', label: 'Sound', kind: 'choice', choices: [['local', 'Play here'], ['remote', 'Play on the remote machine'], ['off', 'Off']] }],
  },
  {
    id: 'security',
    title: 'Security',
    fields: [
      { name: 'require_nla', label: 'Require network level authentication', kind: 'switch', hint: 'Without it, anybody who reaches the machine sees its sign-in screen.' },
      { name: 'pinned_only', label: 'Accept only trusted certificates', kind: 'switch', hint: 'A certificate signed by an authority is refused too, until somebody trusts it here.' },
    ],
  },
  {
    id: 'advanced',
    title: 'Advanced',
    fields: [
      { name: 'auto_reconnect', label: 'Reconnect after an interruption', kind: 'switch' },
      { name: 'connect_timeout', label: 'Wait for the machine', kind: 'number', unit: 's', min: 5, max: 120 },
      { name: 'admin_session', label: 'Administrative session', kind: 'switch' },
      { name: 'client_name', label: 'Client name', kind: 'text' },
      { name: 'alternate_shell', label: 'Start a program', kind: 'text', placeholder: 'C:\\Windows\\notepad.exe', hint: 'Instead of the desktop, when the server allows it.' },
      { name: 'work_dir', label: 'In the folder', kind: 'text' },
      { name: 'load_balance_info', label: 'Load balancing information', kind: 'text' },
    ],
  },
  {
    id: 'toolbar',
    title: 'Toolbar',
    fields: [
      { name: 'toolbar_placement', label: 'Toolbar at the', kind: 'choice', choices: [['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right']] },
      { name: 'toolbar_auto_hide', label: 'Hide the toolbar while it is not used', kind: 'switch' },
      { name: 'show_statistics', label: 'Show statistics at the start', kind: 'switch' },
    ],
  },
] // prettier-ignore

/** The options somebody may prefer for every connection. The server has the same list. */
export const personal: readonly OptionName[] = ['scaling', 'hidpi', 'phone_room', 'quality', 'fps', 'detail', 'keyboard_layout', 'keyboard_mode', 'command_key', 'touch_mode', 'pointer_speed', 'scroll_speed', 'natural_scroll', 'view_only', 'release_on_blur', 'show_statistics', 'toolbar_auto_hide', 'toolbar_placement']
/** Those of a session on top of it. */
export const ofSession: readonly OptionName[] = [...personal, 'display_mode', 'width', 'height', 'max_pixels', 'clipboard', 'files', 'audio', 'wallpaper', 'themes', 'animations', 'window_drag', 'font_smoothing', 'composition', 'auto_reconnect']

export const groupsOf = (ids: readonly string[], only?: readonly OptionName[]): OptionGroup[] =>
  optionGroups.filter((g) => ids.includes(g.id)).map((g) => ({ ...g, fields: g.fields.filter((f) => !only || only.includes(f.name)) })).filter((g) => g.fields.length)

/** Sizes offered as the largest desktop. */
export const pixelLimits: [number, string][] = [[1280 * 720, 'HD (1280 × 720)'], [1920 * 1080, 'Full HD (1920 × 1080)'], [2560 * 1440, 'QHD (2560 × 1440)'], [3840 * 2160, '4K (3840 × 2160)'], [7680 * 4320, '8K (7680 × 4320)']] // prettier-ignore

/** Writes a value for people. */
export function describe(f: OptionField, value: unknown): string {
  if (value === undefined) return ''
  switch (f.kind) {
    case 'switch':
      return value ? 'On' : 'Off'
    case 'choice':
      return f.choices.find(([v]) => v === String(value))?.[1] ?? String(value)
    case 'pixels':
      return pixelLimits.find(([n]) => n === value)?.[1] ?? `${(Number(value) / 1e6).toFixed(1)} megapixels`
    case 'number':
      return `${String(value)}${f.unit ? ` ${f.unit}` : ''}`
    case 'text':
      return String(value) || 'Empty'
  }
}

export function sourceText(o: Schemas['OptionsOrigin'] | undefined): string {
  switch (o?.source) {
    case 'profile':
      return `profile ${o.name ?? ''}`
    case 'folder':
      return `folder ${o.name ?? ''}`
    case 'connection':
      return 'this connection'
    case 'user':
      return 'your preferences'
    case 'session':
      return 'this session'
    case 'policy':
      return 'the policy'
    default:
      return 'default'
  }
}

/** Sets an option, or takes it out with undefined. */
export function withOption(o: Options, name: OptionName, value: unknown): Options {
  const next: Record<string, unknown> = { ...o }
  if (value === undefined) delete next[name]
  else next[name] = value
  return next as Options
}
