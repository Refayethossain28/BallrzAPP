// Renders one series video page to frames or stills.
//   node render.cjs 01-sell-gold.html stills 1.5 7 12      → stills/<name>-<t>.png
//   node render.cjs 01-sell-gold.html video                → frames/<name>/f0000.png …
const { chromium } = require('playwright')
const path = require('path'), fs = require('fs')
;(async () => {
  const [page, mode, ...times] = process.argv.slice(2)
  const name = path.basename(page, '.html')
  const b = await chromium.launch()
  const p = await b.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 })
  const errors = []
  p.on('pageerror', e => errors.push(e.message))
  await p.goto('file://' + path.resolve(page))
  await p.evaluate(() => document.fonts.ready)
  await p.waitForFunction(() => [...document.images].every(i => i.complete))
  if (mode === 'stills') {
    fs.mkdirSync('stills', { recursive: true })
    for (const t of times) { await p.evaluate(t => { window.render(t); window.postRender && window.postRender(t) }, +t); await p.screenshot({ path: `stills/${name}-${t}.png` }) }
  } else {
    const dir = path.join('frames', name)
    fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true })
    for (let i = 0; i < 600; i++) {
      await p.evaluate(t => { window.render(t); window.postRender && window.postRender(t) }, i / 30)
      await p.screenshot({ path: path.join(dir, `f${String(i).padStart(4, '0')}.png`) })
    }
  }
  await b.close()
  if (errors.length) { console.error('page errors:', errors); process.exit(1) }
})()
