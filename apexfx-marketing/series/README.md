# ApexFX TikTok series

Three 20-second 1080×1920 videos in the same style as `../tiktok-promo`.
Finished files are in `out/`. Captions and hashtags are in `CAPTIONS.md`.

## Rebuild

```sh
node render.cjs 01-sell-gold.html video          # writes frames/01-sell-gold/
python3 -I ../tiktok-promo/lounge_jazz.py --transpose -2 --seed 11 --out music/01.wav
ffmpeg -framerate 30 -i frames/01-sell-gold/f%04d.png -i music/01.wav -shortest \
  -c:v libx264 -crf 18 -pix_fmt yuv420p -movflags +faststart -c:a aac -b:a 192k \
  out/apexfx-01-sell-gold.mp4
```

Music: video 2 uses `--transpose 2 --seed 23`, video 3 `--transpose -4 --seed 37`.
`node render.cjs <page> stills 1.5 8.5` saves single frames to `stills/` for checking.
