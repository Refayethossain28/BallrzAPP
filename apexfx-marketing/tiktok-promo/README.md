# ApexFX TikTok promo (20s, 1080×1920)

`apexfx-tiktok.mp4` is ready to upload. Its music is an original lounge-jazz
piano piece synthesised by `lounge_jazz.py` (no samples or borrowed melody),
so it's free to use. Mixed quietly (about -26 LUFS) as background music.

To change it, edit `promo.template.html` (its `render(t)` draws the frame at
time `t` seconds), then from this folder:

```sh
python3 -c "import base64;s=open('promo.template.html').read();open('promo.html','w').write(s.replace('__ICON__',base64.b64encode(open('../../apexfx-ios/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png','rb').read()).decode()))"
node render.cjs stills 1.5 11 19      # check a few frames
node render.cjs video                 # 600 frames into frames/
python3 lounge_jazz.py                # writes lounge_jazz.wav (needs numpy)
ffmpeg -y -framerate 30 -i frames/f%04d.png -i lounge_jazz.wav -shortest \
  -c:v libx264 -crf 18 -pix_fmt yuv420p -movflags +faststart -c:a aac -b:a 192k apexfx-tiktok.mp4
```
Needs Playwright (Chromium) and ffmpeg. `promo.html`, `frames/` and `still-*.png`
are build output; don't commit them.
