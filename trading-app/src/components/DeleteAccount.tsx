'use client'
import { useState } from 'react'
import { signOut } from 'firebase/auth'
import { firebaseAuth } from '@/lib/firebase'
import { authedFetch } from '@/lib/apiFetch'
import { usePro } from '@/lib/usePro'
import { Loader2, Trash2 } from 'lucide-react'

// Permanently deletes the signed-in account: any Pro subscription is
// cancelled, and the journal and sign-in are removed. Required for the
// App Store (rule 5.1.1(v)) and offered on the web too.
export default function DeleteAccount() {
  const [open, setOpen] = useState(false)
  const { pro } = usePro()
  const apple = pro?.source === 'apple'
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const confirmDelete = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await authedFetch('/api/account/delete', { method: 'POST' })
      const data = await res.json().catch(() => ({})) as { deleted?: boolean; error?: string }
      if (!res.ok || !data.deleted) throw new Error(data.error ?? 'Couldn’t delete your account. Please try again.')
      // Clear this device's journal copy, then sign out of the deleted account.
      try {
        for (const k of Object.keys(localStorage)) if (k.toLowerCase().includes('journal')) localStorage.removeItem(k)
      } catch { /* ignore */ }
      await signOut(firebaseAuth()).catch(() => { /* already gone */ })
      window.location.href = '/'
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="w-full flex items-center justify-center gap-2 py-2.5 text-xs text-gray-500 hover:text-sell transition-colors"
      >
        <Trash2 className="w-3.5 h-3.5" /> Delete account
      </button>
    )
  }

  return (
    <div className="card p-6 space-y-3 border border-sell/40">
      <h2 className="text-white font-bold">Delete your account?</h2>
      <p className="text-gray-400 text-xs leading-relaxed">
        This permanently deletes your ApexFX account and your trade journal, and cancels any
        website (card) subscription straight away with no refund for the rest of the period. It can’t be undone.
      </p>
      {apple && (
        <p className="text-yellow-400 text-xs leading-relaxed">
          Your Pro subscription is billed by Apple, and deleting your account doesn’t stop it. Cancel it
          first in your iPhone’s Settings → your name → Subscriptions.
        </p>
      )}
      <input
        value={typed}
        onChange={e => setTyped(e.target.value)}
        placeholder="Type DELETE to confirm"
        autoCapitalize="characters"
        className="w-full bg-surface-muted border border-surface-border rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:border-sell"
      />
      {error && <p className="text-sell text-xs">{error}</p>}
      <div className="flex gap-2">
        <button
          onClick={() => { setOpen(false); setTyped(''); setError(null) }}
          disabled={busy}
          className="flex-1 py-2.5 rounded-xl border border-surface-border text-sm text-gray-300 hover:text-white disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          onClick={() => void confirmDelete()}
          disabled={busy || typed.trim().toUpperCase() !== 'DELETE'}
          className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-sell/90 hover:bg-sell text-white text-sm font-bold disabled:opacity-40"
        >
          {busy && <Loader2 className="w-4 h-4 animate-spin" />} Delete for good
        </button>
      </div>
    </div>
  )
}
