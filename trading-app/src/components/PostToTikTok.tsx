'use client'
import { useState } from 'react'
import { Download, Share2 } from 'lucide-react'
import { postToTikTok } from '@/lib/shareVideo'

// The buttons under a finished video: Post to TikTok (caption copied, share
// sheet opened), plain save/share, and make it again.
export function PostButtons({ file, caption, onShare, onMakeAgain }: {
  file: File; caption: string; onShare: () => void; onMakeAgain: () => void
}) {
  const [hint, setHint] = useState<string | null>(null)
  const post = async () => {
    const r = await postToTikTok(file, caption)
    setHint(r === 'downloaded'
      ? 'Video saved and caption copied. Upload it in TikTok, then paste the caption.'
      : 'Caption copied. Pick TikTok in the share sheet, then paste the caption in the description.')
  }
  return (
    <div className="space-y-2">
      <button onClick={() => void post()}
        className="w-full rounded-xl bg-[#fe2c55] hover:bg-[#ff4b6e] text-white font-bold py-3 flex items-center justify-center gap-2">
        <TikTokMark /> Post to TikTok
      </button>
      {hint && <p className="text-xs text-gray-300">{hint}</p>}
      <div className="grid grid-cols-2 gap-2">
        <button onClick={onShare} className="rounded-xl border border-surface-border text-gray-300 py-3 flex items-center justify-center gap-2">
          <Share2 className="w-4 h-4" /> Save or share
        </button>
        <button onClick={onMakeAgain} className="rounded-xl border border-surface-border text-gray-300 py-3 flex items-center justify-center gap-2">
          <Download className="w-4 h-4" /> Make again
        </button>
      </div>
    </div>
  )
}

// A simple musical-note mark (not TikTok's logo).
function TikTokMark() {
  return (
    <svg viewBox="0 0 24 24" className="w-4 h-4" fill="currentColor" aria-hidden="true">
      <path d="M14 3h3a4 4 0 0 0 4 4v3a7 7 0 0 1-4-1.3V15a6 6 0 1 1-6-6h1v3h-1a3 3 0 1 0 3 3V3z" />
    </svg>
  )
}
