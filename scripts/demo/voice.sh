#!/bin/zsh
# Озвучка видео: фрагменты scripts/demo/narration.md голосом Zoey модели Phonon (Ollama, phonon:latest, Apache 2.0).
# zsh scripts/demo/voice.sh <out-dir> → seg1.wav … seg6.wav
set -eu
out=${1:?out dir}
mkdir -p "$out"
i=0
python3 -c '
import re, sys
text = open(sys.argv[1]).read()
for part in re.split(r"\n\d\. [^\n]*\n", text)[1:]:
    print(part.strip())
' "${0:A:h}/narration.md" | while IFS= read -r line; do
  i=$((i + 1))
  ollama run phonon "$line" --voice Zoey > "$out/seg$i.wav" < /dev/null
  print "seg$i $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$out/seg$i.wav")s"
done
