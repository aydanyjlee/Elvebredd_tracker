#!/bin/sh
# Usage: shot.sh <name> [height]   -> design-options/<name>.png
cd "$(dirname "$0")"
"/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new --disable-gpu --hide-scrollbars \
  --user-agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" \
  --window-size=1440,${2:-1150} --virtual-time-budget=12000 \
  --user-data-dir="C:/Users/aydan/AppData/Local/Temp/claude/s/772145631055/scratchpad/chrome-prof" \
  --screenshot="$(pwd -W)/$1.png" "http://localhost:8765/design-options/$1.html" 2>&1 | grep -i written
