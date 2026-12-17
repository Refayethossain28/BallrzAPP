import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = { title: 'Privacy — ApexFX' }

// Plain-English privacy policy, linked from the Account page and used as the
// App Store privacy policy URL. Keep it in step with what the app does.
export default function PrivacyPage() {
  const h = 'text-white font-semibold mt-6 mb-2'
  return (
    <main className="max-w-2xl mx-auto px-4 py-10 text-sm text-gray-300 leading-relaxed">
      <Link href="/" className="text-blue-400 text-xs">← ApexFX</Link>
      <h1 className="text-white text-2xl font-bold mt-4">Privacy policy</h1>
      <p className="text-gray-500 text-xs mt-1">Last updated 14 December 2026</p>

      <h2 className={h}>What we collect</h2>
      <ul className="list-disc pl-5 space-y-1">
        <li><b>Account:</b> your email address and sign-in details, held by Google Firebase Authentication.</li>
        <li><b>Trade journal:</b> the analyses you save and their outcomes, stored in Google Firebase so they sync across your devices.</li>
        <li><b>Screenshots you choose to analyse:</b> sent to Anthropic’s Claude AI to produce the trade plan. We don’t keep the full images; the journal stores a small thumbnail.</li>
        <li><b>Subscription:</b> if you subscribe on the website, Stripe handles your payment details. We never see your card number.</li>
        <li><b>Public results:</b> an anonymous copy of each AI trade plan (instrument, verdict, price levels and the AI’s short written reasoning, with no link to your account or your screenshot), used to publish the AI’s track record and to help the AI learn from how its past plans turned out.</li>
        <li><b>Usage counts:</b> how many AI analyses you’ve used, to apply the fair-use limits.</li>
        <li><b>Push alerts:</b> if you turn them on in a browser, the browser’s push address.</li>
      </ul>

      <h2 className={h}>What we don’t do</h2>
      <p>No advertising, no tracking across other apps or websites, and we don’t sell your data.</p>

      <h2 className={h}>Who processes it</h2>
      <p>Google Firebase (hosting, sign-in, database), Anthropic (AI analysis), Stripe (payments, website only).
        Each handles the data only to provide its service.</p>

      <h2 className={h}>Deleting your data</h2>
      <p>Signed in, go to Account → Delete account. That deletes your sign-in, your journal and your usage
        record, and cancels any subscription straight away. Stripe keeps past invoices as the law requires.</p>

      <h2 className={h}>Not financial advice</h2>
      <p>ApexFX gives AI-generated analysis for education. It can be wrong. It doesn’t place trades.</p>
    </main>
  )
}
