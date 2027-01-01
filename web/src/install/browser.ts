/** The browser, as far as the way to install differs. */
export type Kind = 'ios-safari' | 'ios-chrome' | 'ios-other' | 'mac-safari' | 'android' | 'firefox-android' | 'chromium' | 'other'

export function browserKind(): Kind {
  const ua = navigator.userAgent
  // An iPad says that it is a Mac. A Mac has no touch screen.
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
    if (/CriOS\//.test(ua)) return 'ios-chrome'
    return /Version\/.*Safari\//.test(ua) && !/FxiOS|EdgiOS|OPiOS|OPT\//.test(ua) ? 'ios-safari' : 'ios-other'
  }
  if (/Firefox\//.test(ua)) return /Android/.test(ua) ? 'firefox-android' : 'other'
  if (/Chrome\/|Chromium\//.test(ua)) return /Android/.test(ua) ? 'android' : 'chromium'
  return /Macintosh.*Version\/.*Safari\//.test(ua) ? 'mac-safari' : 'other'
}

/**
 * An app on the Home Screen of an iPhone or iPad. A web app in the Dock of a Mac
 * says standalone too, so the browser is asked as well.
 */
export const inIosApp = () => (navigator as { standalone?: boolean }).standalone === true && browserKind().startsWith('ios')

export const onAndroid = () => /Android/.test(navigator.userAgent)
