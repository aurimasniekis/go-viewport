import * as React from 'react'
import { Button, Notice, Text } from '@aurimasniekis/ts-x-ui'
import { announce } from '@aurimasniekis/ts-x-ui/notifications'
import { Share } from 'lucide-react'
import { installed } from '@/session/address'
import { browserKind, onAndroid, type Kind } from './browser'
import { showPrompt, useSavedPrompt } from './prompt'

interface Props {
  name: string
  icon?: string
  /** The manifest the document has while this is shown. */
  manifest: string
  /** The app of ViewPort itself, not of one connection. */
  library?: boolean
}

/** One app with the way to install it: the browser's own dialog, or what to tap. */
export function InstallApp({ name, icon, manifest, library }: Props) {
  const prompt = useSavedPrompt(manifest)
  const [result, setResult] = React.useState<'done' | 'failed'>()
  const install = 'install' in navigator ? () => (navigator as unknown as { install(): Promise<unknown> }).install() : undefined
  const offered = !!install || !!prompt

  // Nothing may be awaited before the browser is asked: it takes only a fresh tap.
  async function ask() {
    setResult(undefined)
    try {
      if (install) await install()
      else if ((await showPrompt(prompt!)).outcome !== 'accepted') return
      setResult('done')
    } catch (e) {
      // Somebody who cancelled knows it.
      if ((e as Error).name !== 'AbortError') setResult('failed')
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        {icon && <img src={icon} alt="" width={56} height={56} className="size-14 rounded-xl" />}
        <Text className="min-w-0 break-words font-semibold">{name}</Text>
      </div>
      {result === 'done' ? (
        <Text role="status">It was installed. Open it from your apps.</Text>
      ) : installed() ? (
        <Elsewhere />
      ) : (
        <>
          {result === 'failed' && <Notice tone="danger">The browser could not install it.</Notice>}
          {offered && result !== 'failed' ? (
            <Button variant="primary" block onClick={() => void ask()}>
              Install
            </Button>
          ) : (
            <Steps kind={browserKind()} library={library} />
          )}
          {/* Firefox makes the app by itself. */}
          {onAndroid() && browserKind() !== 'firefox-android' && (
            <Text size="meta" tone="muted">
              On Android, Chrome sends the name “{name}” to Google to make the app.
            </Text>
          )}
        </>
      )}
    </div>
  )
}

/** An app has no menu to install from, and on an iPhone no address to copy. */
function Elsewhere() {
  const copy = () =>
    void navigator.clipboard.writeText(location.href).then(
      () => announce('The link was copied. Paste it into your browser.', 'success'),
      () => announce('The browser refused to copy.', 'error'),
    )
  return (
    <div className="flex flex-col gap-3">
      <Text>Open this page in your browser to install it.</Text>
      <Button block onClick={copy}>
        Copy the link
      </Button>
    </div>
  )
}

const ShareIcon = () => <Share aria-hidden="true" className="inline size-4 align-text-bottom" />

function Steps({ kind, library }: { kind: Kind; library?: boolean }) {
  switch (kind) {
    case 'ios-safari':
    case 'ios-chrome':
    case 'ios-other':
      // The names, and where things are, are those of Apple's user guide and of Chrome's help.
      return (
        <div className="flex flex-col gap-3">
          <Text>Tap Share, then Add to Home Screen.</Text>
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
            <li>
              {kind === 'ios-safari' ? (
                <>
                  Tap Share <ShareIcon />. If you do not see it, tap the Page Menu button first, then Share. On an iPhone it is at the bottom of the screen, left of the address.
                </>
              ) : kind === 'ios-chrome' ? (
                <>
                  Tap Share <ShareIcon /> at the right of the address bar.
                </>
              ) : (
                <>
                  Open the share menu of this browser <ShareIcon />.
                </>
              )}
            </li>
            <li>If you see View More, tap it.{kind === 'ios-safari' && ' On an iPad you need this.'}</li>
            <li>Scroll down the list and tap Add to Home Screen.{kind === 'ios-safari' && ' If it is not there, tap Edit Actions at the end of the list and add it.'}</li>
            <li>{kind === 'ios-safari' ? 'If you see Open as Web App, turn it on. Then tap Add.' : 'Tap Add.'}</li>
          </ol>
          {kind !== 'ios-safari' && (
            <Text size="meta" tone="muted">
              If Add to Home Screen is not there, open this page in Safari.
            </Text>
          )}
        </div>
      )
    case 'mac-safari':
      return <Text>In the menu bar choose File, then Add to Dock. This needs macOS 14 or later.</Text>
    case 'android':
      return (
        <Text>
          In Chrome: tap More at the right of the address bar, then Install and create shortcut, then Install.
          {!library && ' If it offers to open ViewPort instead, remove the ViewPort app, install this connection first, then ViewPort again.'}
        </Text>
      )
    case 'firefox-android':
      // The names are those in Firefox's own code.
      return <Text>Open the Firefox menu, tap More, then Add app to Home screen. If it is not there, tap Add to Home screen.</Text>
    case 'chromium':
      return <Text>Open the browser menu and choose to install this page as an app.</Text>
    default:
      return <Text>This browser cannot install it from here. Open this page in Chrome, Edge or Safari.</Text>
  }
}
