import { applicationDefault, cert, getApps, initializeApp, type App } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'

// Server-only Firebase Admin access for the API routes.
//
// On Firebase App Hosting (Cloud Run) the runtime's own service account is
// picked up automatically (Application Default Credentials). Elsewhere (e.g.
// Render) set FIREBASE_SERVICE_ACCOUNT to a service-account JSON.

const PROJECT_ID = 'apexvip-1b4a9'

export function adminApp(): App {
  const existing = getApps()[0]
  if (existing) return existing
  const svcJson = process.env.FIREBASE_SERVICE_ACCOUNT
  if (svcJson) {
    return initializeApp({ credential: cert(JSON.parse(svcJson) as Parameters<typeof cert>[0]) })
  }
  return initializeApp({ credential: applicationDefault(), projectId: PROJECT_ID })
}

export function adminDb(): Firestore {
  return getFirestore(adminApp())
}

export interface SignedInUser { uid: string; email: string | null; emailVerified: boolean }

// Reads "Authorization: Bearer <Firebase ID token>" and verifies it.
// Returns null for a missing, expired or forged token.
export async function signedInUser(request: Request): Promise<SignedInUser | null> {
  const header = request.headers.get('authorization') ?? ''
  const m = /^Bearer\s+(.+)$/i.exec(header)
  if (!m) return null
  try {
    const decoded = await getAuth(adminApp()).verifyIdToken(m[1])
    return { uid: decoded.uid, email: decoded.email ?? null, emailVerified: decoded.email_verified === true }
  } catch {
    return null
  }
}
