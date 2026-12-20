# Generates the Day 1 voiceover lines with Kokoro and fits each to its scene.
import sys, soundfile as sf
from kokoro_onnx import Kokoro
d = sys.argv[1]
k = Kokoro(f'{d}/kokoro-v1.0.onnx', f'{d}/voices-v1.0.bin')
voice = sys.argv[2] if len(sys.argv) > 2 else 'af_heart'
lines = [  # (start s, max length s, text)
  (0.15, 3.0, "Day one. I'm letting an AI trade a hundred grand."),
  (3.45, 3.9, "It's a demo account, so practice money. Zero trades. Autopilot on."),
  (7.6, 4.7, "The rules. It picks every trade, I can't touch them, and every loss gets posted."),
  (12.5, 3.0, "It's already scanning eleven markets."),
  (15.7, 1.9, "Up or down in thirty days?"),
  (17.9, 1.8, "Follow for day two."),
]
for i, (start, cap, text) in enumerate(lines):
    speed = 1.1
    while True:
        a, sr = k.create(text, voice=voice, speed=speed, lang='en-us')
        dur = len(a) / sr
        if dur <= cap or speed >= 1.5: break
        speed += 0.05
    sf.write(f'{d}/vo{i}.wav', a, sr)
    print(i, start, round(dur, 2), round(speed, 2))
