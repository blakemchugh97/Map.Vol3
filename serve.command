#!/bin/bash
# Double-click this file to run the T2C Dispatch Map locally.
# It serves the folder over HTTP (required — the app can't run from file://)
# and opens it in your browser. Press Ctrl+C in the Terminal window to stop.

cd "$(dirname "$0")" || exit 1
PORT=8000

# If the port is busy, step up until we find a free one.
while lsof -i ":$PORT" >/dev/null 2>&1; do
  PORT=$((PORT + 1))
done

# Pull the latest daily IMSR data (the GitHub bot commits imsr-live.json every morning).
# Runs in the background and only ever fast-forwards: it never merges, never touches
# uncommitted work, and fails silently when offline or when this folder is not a git repo.
( GIT_TERMINAL_PROMPT=0 git pull --ff-only --quiet >/dev/null 2>&1 & )   # never prompts for a password

URL="http://localhost:$PORT/"
echo "──────────────────────────────────────────────"
echo "  T2C Dispatch Intelligence Map"
echo "  Serving at: $URL"
echo "  Stop with:  Ctrl+C"
echo "──────────────────────────────────────────────"

# Open the browser a moment after the server starts.
( sleep 1; open "$URL" ) &

python3 -m http.server "$PORT"
