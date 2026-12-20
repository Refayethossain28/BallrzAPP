# ApexFX TikTok series

Twelve 20-second 1080×1920 videos in the same style as `../tiktok-promo`.
Finished files are in `out/`.

They use a native look so they read like a creator's own edit rather than a
template: TikTok Sans in TikTok-style caption boxes, outlined statement text,
a flat dark screen with no phone mockup or glows, hard cuts with a short
punch-in (`postRender` in `common.js`, called by `render.cjs`), and light film
grain added at encode. TikTok Sans is under the SIL Open Font License
(`fonts/LICENSE-TikTokSans.txt`). Captions and hashtags are in `CAPTIONS.md`.

## Rebuild

```sh
node render.cjs 01-sell-gold.html video          # writes frames/01-sell-gold/
python3 -I ../tiktok-promo/lounge_jazz.py --transpose -2 --seed 11 --out music/01.wav
ffmpeg -framerate 30 -i frames/01-sell-gold/f%04d.png -i music/01.wav -shortest \
  -vf "noise=alls=7:allf=t+u" -c:v libx264 -preset slow -crf 24 -pix_fmt yuv420p -movflags +faststart -c:a aac -b:a 192k \
  out/apexfx-01-sell-gold.mp4
```

Music (`--transpose`, `--seed`): 01 −2/11, 02 2/23, 03 −4/37, 04 0/41, 05 3/53,
06 −1/67, 07 −3/83, 08 −5/97, 09 2/109, 10 4/131, 11 −2/149, 12 1/163.
`node render.cjs <page> stills 1.5 8.5` saves single frames to `stills/` for checking.

## Voiceover (12)

`out/apexfx-12-day-1-voiceover.mp4` adds a spoken voiceover made with the
open Kokoro text-to-speech model (voice `af_heart`). `voiceover-12.py` writes
one clip per scene, sped up a little if a line would run past its scene; the
clips are mixed over the music with ffmpeg (`adelay` per clip, loudnorm to
−15 LUFS, music raised 9 dB under the voice).
