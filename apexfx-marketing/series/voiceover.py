# Voiceover lines for every series video, timed to its scenes, made with the
# open Kokoro text-to-speech model (kokoro-onnx). Writes one clip per line to
# <outdir>/<video>/vo<i>.wav plus starts.txt; mix with voiceover-mix.sh.
#   python voiceover.py <model dir> <out dir> [video ...]
# Each line is (start s, longest it may run s, text). A line that would run
# past its slot is sped up a little (1.1x normal, up to 1.5x).
import os, sys, soundfile as sf
from kokoro_onnx import Kokoro

VOICE = 'af_heart'
SPEC = {
  '01-sell-gold': [
    (0.15, 2.6, "The AI said sell. Here's exactly why."),
    (3.0, 2.9, "I gave it the four-hour gold chart."),
    (6.1, 2.4, "First, lower highs."),
    (8.7, 2.0, "Sellers defend twenty-three forty."),
    (11.0, 4.2, "So the plan: sell here, stop above the last high, target twice the risk."),
    (15.5, 2.1, "And if it closes above the stop, it's wrong."),
    (17.9, 1.9, "ApexFX. Link in bio."),
  ],
  '02-three-timeframes': [
    (0.15, 2.6, "Only checking one timeframe? That's half the picture."),
    (3.0, 4.2, "Screenshot the four-hour, the one-hour and the fifteen-minute."),
    (7.5, 2.2, "The AI reads them together."),
    (10.0, 5.4, "And gives you one plan that fits all three, not three plans that disagree."),
    (15.7, 1.9, "Up to three screenshots."),
    (17.9, 1.9, "Link in bio."),
  ],
  '03-three-numbers': [
    (0.15, 2.7, "Never enter a trade without these three numbers."),
    (3.1, 3.3, "One. Entry. Where you get in."),
    (6.7, 2.8, "Two. Stop loss. Where you're wrong, decided before you enter."),
    (9.7, 2.8, "Three. Take profit. Where you get paid."),
    (12.7, 2.8, "Then check the risk against the reward."),
    (15.7, 2.1, "ApexFX gives you all three from one screenshot."),
    (17.9, 1.9, "Link in bio."),
  ],
  '04-no-trade': [
    (0.15, 2.5, "The best trade today might be no trade."),
    (2.9, 4.5, "Is this a setup? Looks like one at first."),
    (7.7, 2.4, "But it's choppy. No clear direction."),
    (10.3, 4.8, "So the AI says: wait. Sitting out is a decision too."),
    (15.5, 2.2, "An AI that tells you when to sit out."),
    (17.9, 1.9, "Link in bio."),
  ],
  '05-stop-placement': [
    (0.15, 2.6, "Here's why your stop loss keeps getting hit."),
    (3.0, 2.3, "You buy here."),
    (5.5, 4.0, "Stop too tight, and normal noise takes you out. Then price goes your way."),
    (9.7, 5.6, "Put it beyond the swing low, so a wick has to break the structure to stop you out."),
    (15.7, 2.1, "Give the trade room. Then size it down."),
    (17.9, 1.9, "Link in bio."),
  ],
  '06-position-size': [
    (0.15, 2.6, "How big should your trade actually be?"),
    (3.0, 7.2, "The one percent rule. On a thousand pound account, you risk ten pounds. Over a twenty pip stop, that's fifty pence a pip."),
    (10.5, 5.0, "Wider stop? Smaller size. Forty pips is twenty-five pence a pip. Same ten pounds at risk."),
    (15.7, 2.1, "ApexFX works it out from your plan."),
    (17.9, 1.9, "Link in bio."),
  ],
  '07-journal': [
    (0.15, 2.5, "Still updating your trading journal by hand?"),
    (2.9, 3.6, "You log your trades."),
    (6.7, 1.8, "Then life gets busy."),
    (8.7, 3.2, "ApexFX checks them against real prices for you."),
    (12.1, 3.2, "Losses included. That's the point."),
    (15.5, 2.2, "A trading journal that updates itself."),
    (17.9, 1.9, "Link in bio."),
  ],
  '08-public-results': [
    (0.15, 2.6, "Most signal sellers hide their losses."),
    (3.0, 4.1, "Every AI plan is logged. No cherry-picking, no deleting."),
    (7.3, 4.0, "It's scored on real prices. Did it hit the target or the stop?"),
    (11.5, 4.0, "Then published, losses too, on a page anyone can check."),
    (15.7, 2.1, "Check the record before you pay."),
    (17.9, 1.9, "Link in bio."),
  ],
  '09-2am-setup': [
    (0.15, 2.6, "You spot a setup at two A.M."),
    (3.0, 3.3, "Screenshot it."),
    (6.5, 2.8, "Drop it into ApexFX."),
    (9.5, 6.0, "Read the plan: why, where to get in, where you're wrong, and where to take profit."),
    (15.7, 2.1, "Get the plan. Then decide."),
    (17.9, 1.9, "Link in bio."),
  ],
  '10-ai-learns': [
    (0.15, 2.5, "Does your trading AI ever check if it was right?"),
    (3.0, 4.8, "Ours does. Every call gets scored on real prices."),
    (8.1, 4.4, "Then it studies its own record for setups like this one."),
    (12.7, 2.8, "So the next call is smarter."),
    (15.7, 2.1, "An AI that learns from every result."),
    (17.9, 1.9, "Link in bio."),
  ],
  '11-autopilot': [
    (0.15, 2.9, "I gave my trading AI its own demo account."),
    (3.3, 4.3, "It scans eleven markets, on fifteen-minute, one-hour and four-hour charts."),
    (7.9, 4.4, "It makes its own call, and places it on the demo account."),
    (12.6, 3.0, "And every result goes public."),
    (15.8, 1.9, "No cherry-picking. Wins and losses."),
    (17.9, 1.9, "Follow to watch it."),
  ],
  '12-day-1': [
    (0.15, 3.0, "Day one. I'm letting an AI trade a hundred grand."),
    (3.45, 3.9, "It's a demo account, so practice money. Zero trades. Autopilot on."),
    (7.6, 4.7, "The rules. It picks every trade, I can't touch them, and every loss gets posted."),
    (12.5, 3.0, "It's already scanning eleven markets."),
    (15.7, 1.9, "Up or down in thirty days?"),
    (17.9, 1.8, "Follow for day two."),
  ],
  '13-spread': [
    (0.15, 3.0, "My AI was down fourteen hundred pounds in fifteen minutes."),
    (3.45, 4.0, "Sunday night. The market reopens, it opens five trades. All red."),
    (7.75, 4.5, "But the calls weren't the problem. At the reopen, the gap between the buy and sell price is huge."),
    (12.5, 3.0, "So now it waits for spreads to settle, and won't stack one bet."),
    (15.7, 1.9, "Every mistake gets posted."),
    (17.9, 1.8, "Follow for day two."),
  ],
}

model, out = sys.argv[1], sys.argv[2]
names = sys.argv[3:] or list(SPEC)
k = Kokoro(f'{model}/kokoro-v1.0.onnx', f'{model}/voices-v1.0.bin')
for name in names:
    d = os.path.join(out, name); os.makedirs(d, exist_ok=True)
    starts = []
    for i, (start, cap, text) in enumerate(SPEC[name]):
        speed = 1.1
        while True:
            a, sr = k.create(text, voice=VOICE, speed=speed, lang='en-us')
            dur = len(a) / sr
            if dur <= cap or speed >= 1.5: break
            speed = round(speed + 0.05, 2)
        sf.write(f'{d}/vo{i}.wav', a, sr)
        starts.append(str(start))
        flag = '  OVER' if dur > cap else ''
        print(f'{name} {i} at {start}s: {dur:.2f}s (slot {cap}) x{speed}{flag}')
    open(f'{d}/starts.txt', 'w').write(' '.join(starts))
