const { chromium } = require('playwright')
const path = require('path'), fs = require('fs')
;(async () => {
  const [mode, ...rest] = process.argv.slice(2)
  const b = await chromium.launch()
  const p = await b.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 })
  await p.goto('file://' + path.resolve('promo.html'))
  await p.evaluate(() => document.fonts.ready)
  if (mode === 'stills') {
    for (const t of rest) { await p.evaluate(t => window.render(t), +t); await p.screenshot({ path: `still-${t}.png` }) }
  } else {
    fs.mkdirSync('frames', { recursive: true })
    const fps = 30, dur = 20
    for (let i = 0; i < fps * dur; i++) {
      await p.evaluate(t => window.render(t), i / fps)
      await p.screenshot({ path: `frames/f${String(i).padStart(4, '0')}.png` })
    }
  }
  await b.close()
})()
