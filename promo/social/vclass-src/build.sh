#!/bin/bash
# Rebuilds both V-Class promos. Needs ffmpeg, playwright, python3 + numpy/scipy.
# Captions and timing live in p/index.html (the ADS object).
set -e; cd "$(dirname "$0")"; R=../../..; mkdir -p p/van p/jet; cp $R/vehicles/concierge-bell.jpg p/bell.jpg
clip(){ ffmpeg -v error -y -ss $1 -t $2 -i $R/splash-advert.mp4 -an -vf "setpts=(PTS-STARTPTS)*$3,minterpolate=fps=30:mi_mode=mci:mc_mode=aobmc:vsbmc=1:me_mode=bidir,scale=1080:1920:flags=lanczos,unsharp=5:5:0.5" -q:v 2 p/$4/%03d.jpg; }
clip 0 0.9 4.0 van; clip 3.0 1.04 3.4 jet
for a in business family; do
  python3 score.py $a; node render.js $a full 0 2 & node render.js $a full 1 2 & wait
  ffmpeg -v error -y -framerate 30 -i f_$a/%04d.jpg -i $a.wav -af loudnorm=I=-15:TP=-2:LRA=11 -ar 48000 -c:v libx264 -crf 21 \
    -vf "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p" -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:a aac -b:a 192k -movflags +faststart ../apexvip-vclass-$a.mp4
done
