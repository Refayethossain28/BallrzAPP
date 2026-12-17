# ApexFX TikTok promo (20s, 1080×1920)

`apexfx-tiktok.mp4` is ready to upload (silent: add a sound in TikTok).

To change it, edit `promo.template.html` (its `render(t)` draws the frame at
time `t` seconds), then from this folder:

```sh
python3 -c "import base64;s=open('promo.template.html').read();open('promo.html','w').write(s.replace('__ICON__',base64.b64encode(open('../../apexfx-ios/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png','rb').read()).decode()))"
node render.cjs stills 1.5 11 19      # check a few frames
node render.cjs video                 # 600 frames into frames/
ffmpeg -y -framerate 30 -i frames/f%04d.png -f lavfi -i anullsrc=r=44100:cl=stereo -shortest \
  -c:v libx264 -crf 18 -pix_fmt yuv420p -movflags +faststart -c:a aac apexfx-tiktok.mp4
```
Needs Playwright (Chromium) and ffmpeg. `promo.html`, `frames/` and `still-*.png`
are build output; don't commit them.
