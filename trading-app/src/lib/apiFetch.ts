'use client'
import { onAuthStateChanged } from 'firebase/auth'
import { firebaseAuth } from './firebase'

// fetch() that proves who the user is to our own API routes: attaches the
// signed-in user's Firebase ID token as "Authorization: Bearer …". Signed-out
// calls go through without it (the server then serves the free tier).

let authReady: Promise<void> | null = null
function waitForAuth(): Promise<void> {
  // The first auth-state callback means Firebase has restored any session.
  authReady ??= new Promise(resolve => {
    const stop = onAuthStateChanged(firebaseAuth(), () => { stop(); resolve() })
  })
  return authReady
}

export async function authedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  await waitForAuth()
  const user = firebaseAuth().currentUser
  const headers = new Headers(init.headers)
  if (user) headers.set('Authorization', `Bearer ${await user.getIdToken()}`)
  return fetch(input, { ...init, headers })
}
