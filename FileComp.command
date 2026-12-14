#!/bin/bash
# Spustí FileComp lokálne: malý webový server na 127.0.0.1:8790 a otvorí ho v prehliadači.
# Port je pevný, aby sa rozpracované porovnanie a jeho história (IndexedDB) pri ďalšom spustení našli.
cd "$(dirname "$0")" || exit 1
PORT=8790
URL="http://127.0.0.1:$PORT/"
if curl -s -o /dev/null "$URL"; then
  open "$URL"            # server už beží
  exit 0
fi
python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 &
SERVER=$!
sleep 0.6
open "$URL"
echo "FileComp beží na $URL – toto okno nechaj otvorené, zatvorením (alebo Ctrl+C) sa server zastaví."
wait $SERVER
