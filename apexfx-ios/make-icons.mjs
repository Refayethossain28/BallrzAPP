// Writes the 1024×1024 App Store icon and the launch-screen image from the same drawing as the web icons
// (../trading-app/scripts/generate-icons.mjs). Opaque RGB with full-bleed
// artwork: iOS rounds the corners itself and rejects icons with alpha.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { drawIcon } from '../trading-app/scripts/generate-icons.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const out = path.join(dir, 'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png')
fs.writeFileSync(out, drawIcon(1024, 0.98, true))
console.log('wrote', path.relative(dir, out))

// Launch screen: the same dark backdrop with a small logo in the middle.
// The storyboard fills the screen with it, so the centre stays visible.
const splash = drawIcon(2732, 0.28, true)
for (const name of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
  const p = path.join(dir, 'ios/App/App/Assets.xcassets/Splash.imageset', name)
  fs.writeFileSync(p, splash)
  console.log('wrote', path.relative(dir, p))
}
