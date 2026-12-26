#!/usr/bin/env bash
# Updates the bot and keeps it running in the background. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"

[ -f .env ] || { echo "No .env file yet. Run: cp .env.example .env && nano .env"; exit 1; }
if [ "${1:-}" != "--no-pull" ]; then
  echo "==> Downloading the newest code"
  # npm sometimes rewrites package-lock.json, which would block the download. Changes are kept in the stash.
  git diff --quiet HEAD || git stash
  git pull --ff-only
  exec bash update.sh --no-pull # continue with the new version of this script
fi

echo "==> Installing"
npm ci --no-fund --no-audit
if [ ! -x /usr/games/stockfish ] && ! command -v stockfish >/dev/null && command -v apt-get >/dev/null && [ "$(id -u)" = 0 ]; then
  echo "==> Installing Stockfish, for the chess cheat check"
  { apt-get install -y -qq stockfish || { apt-get update -qq && apt-get install -y -qq stockfish; }; } >/dev/null 2>&1 || echo "Could not install Stockfish. The bot runs without the chess engine check."
fi
echo "==> Backing up the database"
npm run -s backup

command -v pm2 >/dev/null || { echo "==> Installing pm2"; npm install -g pm2 --no-fund --no-audit; }
echo "==> Starting"
if pm2 describe arena >/dev/null 2>&1; then
  pm2 restart arena --update-env
else
  pm2 start npm --name arena -- start
  # Start again after a reboot. Needs root and systemd; the bot runs either way.
  if [ "$(id -u)" = 0 ]; then pm2 startup systemd -u root --hp "$HOME" >/dev/null 2>&1 || echo "Could not turn on start after reboot."; fi
fi
pm2 save >/dev/null
sleep 6
pm2 logs arena --lines 12 --nostream
echo
grep -q "^LTC_ADDRESS=." .env || echo "Deposits are off. Turn them on with: npm run address -- YOUR_LITECOIN_ADDRESS"
echo "Done. You can close this terminal. Now run /setup in Discord to refresh the buttons."
