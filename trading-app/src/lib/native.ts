'use client'
import { useEffect, useState } from 'react'

// The ApexFX iPhone app (apexfx-ios/) loads this site in a native web view
// and adds this marker to the user agent (capacitor.config.json →
// appendUserAgent). Inside it:
// - nothing is sold and nothing points to buying (App Store rule 3.1.1);
//   people who subscribed on the web just sign in (rule 3.1.3(b));
// - Google sign-in is hidden: Google blocks it inside app web views;
// - web push isn't offered: iOS web views can't receive it.
export const NATIVE_UA_MARKER = 'ApexFXiOS'

export function isNativeApp(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent.includes(NATIVE_UA_MARKER)
}

// False on the server and the first render (so hydration matches), then the
// real answer.
export function useNativeApp(): boolean {
  const [native, setNative] = useState(false)
  useEffect(() => { setNative(isNativeApp()) }, [])
  return native
}
