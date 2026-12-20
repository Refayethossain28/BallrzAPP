'use client'

// One tap from a finished video to TikTok: the caption goes on the clipboard
// and the phone's share sheet opens with the video, where TikTok is one of
// the choices; paste the caption there. (TikTok's own posting API only lets
// audited apps post publicly, so this stays a person's tap.)
// The clipboard write isn't awaited before share(), so the tap still counts
// as the user's gesture for the share sheet (Safari is strict about this).
export async function postToTikTok(file: File, caption: string): Promise<'shared' | 'cancelled' | 'downloaded'> {
  void navigator.clipboard?.writeText(caption).catch(() => {})
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return 'shared'
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') return 'cancelled'
    }
  }
  // No share sheet (most desktop browsers): save the file instead.
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url; a.download = file.name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return 'downloaded'
}
