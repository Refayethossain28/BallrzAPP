#!/bin/bash
# Mixes the voiceover clips from voiceover.py over a video's music and writes
# out/voiceover/apexfx-<video>.mp4 (picture copied from out/apexfx-<video>.mp4).
#   ./voiceover-mix.sh <clips dir> <video>
set -e
cd "$(dirname "$0")"
clips=$1/$2; n=$2; nn=${n%%-*}
read -ra starts < "$clips/starts.txt" || true  # no trailing newline
inputs=(-i "music/$nn.wav"); filter=''; labels=''
for i in "${!starts[@]}"; do
  ms=$(python3 -c "print(int(${starts[$i]} * 1000))")
  inputs+=(-i "$clips/vo$i.wav")
  filter+="[$((i + 1)):a]aresample=48000,adelay=$ms|$ms[v$i];"; labels+="[v$i]"
done
filter+="${labels}amix=inputs=${#starts[@]}:normalize=0,loudnorm=I=-15:TP=-2[vo];"
filter+="[0:a]volume=9dB[m];[m][vo]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.89[out]"
mkdir -p out/voiceover
ffmpeg -loglevel error -y "${inputs[@]}" -filter_complex "$filter" -map '[out]' -ar 48000 "$clips/mix.wav"
ffmpeg -loglevel error -y -i "out/apexfx-$n.mp4" -i "$clips/mix.wav" -map 0:v -map 1:a -c:v copy \
  -c:a aac -b:a 192k -shortest -movflags +faststart "out/voiceover/apexfx-$n.mp4"
echo "out/voiceover/apexfx-$n.mp4"
