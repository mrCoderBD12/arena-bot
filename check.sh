#!/usr/bin/env bash
# Shows what uses the processor and storage. It changes nothing.
# bash check.sh --clean also removes files that are safe to remove. Never touches the database, .env or programs.
set -uo pipefail
export LC_ALL=C
cd "$(dirname "$0")"
here=$PWD
pm2_dir=${PM2_HOME:-$HOME/.pm2}
size() { du -sxh "$@" 2>/dev/null | awk '{print $1}' | head -1; }
line() { printf '  %-34s %s\n' "$1" "${2:-none}"; }
free_kb() { df -Pk "$here" | awk 'NR==2 {print $4}'; }
# Backups that are both older than 14 days and not among the 10 newest of their kind.
old_backups() { for kind in 'arena-*.db' 'channels-*.json'; do find backups -maxdepth 1 -type f -name "$kind" -printf '%f\n' 2>/dev/null | sort -r | tail -n +11; done | while read -r f; do find "backups/$f" -mtime +14; done; }
big_logs() { find "$pm2_dir/logs" "$pm2_dir/pm2.log" -maxdepth 1 -type f -name '*.log' -size +10M 2>/dev/null; }

if [ "${1:-}" = "--clean" ]; then
  before=$(free_kb)
  echo "==> Removing download caches"
  command -v npm >/dev/null && npm cache clean --force >/dev/null 2>&1
  if [ "$(id -u)" = 0 ]; then
    command -v apt-get >/dev/null && apt-get clean
    command -v journalctl >/dev/null && { echo "==> Keeping 100 MB of system logs"; journalctl --vacuum-size=100M >/dev/null 2>&1; }
  fi
  echo "==> Shortening bot logs over 10 MB to their last 5000 lines"
  big_logs | while read -r f; do t=$(mktemp) && tail -n 5000 "$f" > "$t" && cat "$t" > "$f"; rm -f "$t"; echo "  $f"; done
  echo "==> Removing backups older than 14 days, except the 10 newest"
  old_backups | while read -r f; do rm -f -- "$f" && echo "  $f"; done
  echo "Freed about $(( ($(free_kb) - before) / 1024 )) MB."
  exit 0
fi

echo "== Server"
line "Processor cores" "$(nproc)"
line "Load (1, 5, 15 minutes)" "$(cut -d' ' -f1-3 /proc/loadavg) (in a container this can be the whole host)"
line "Memory" "$(free -m | awk '/^Mem/ {print $3 " of " $2 " MB used"}')"
line "Storage" "$(df -Ph "$here" | awk 'NR==2 {print $3 " of " $2 " used (" $5 ")"}')"

echo; echo "== Programs using the most processor right now (100 = one full core)"
top -b -n 2 -d 3 -w 200 -c 2>/dev/null | awk '/^ *PID/ {n++; next} n==2 && NF>11 && $9+0>=1 {s=""; for (i=12;i<=NF;i++) s=s" "$i; printf "  %5s%%  %-10s pid %-8s%s\n", $9, $2, $1, substr(s,1,90); if (++k==8) exit} END {if (!k) print "  Nothing uses more than 1%."}'

echo; echo "== Programs using the most memory"
ps -eo rss,user:12,pid,args --sort=-rss | awk 'NR>1 && NR<8 {s=""; for (i=4;i<=NF;i++) s=s" "$i; printf "  %5d MB  %-10s pid %-8s%s\n", $1/1024, $2, $3, substr(s,1,90)}'

echo; echo "== Bot"
if command -v pm2 >/dev/null; then
  pm2 jlist 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", (d) => s += d).on("end", () => {
      let l = []; try { l = JSON.parse(s.slice(s.indexOf("[{"))); } catch {}
      if (!l.length) console.log("  pm2 runs nothing.");
      for (const p of l) { const e = p.pm2_env, min = Math.round((Date.now() - e.pm_uptime) / 60000);
        console.log(`  ${p.name}: ${e.status}, running for ${min} minutes, ${e.restart_time} restarts, ${e.unstable_restarts} of them quick crashes, in ${e.pm_cwd}`); }
      if (l.filter((p) => /arena/.test(p.name + p.pm2_env.pm_cwd)).length > 1) console.log("  WARNING: the bot runs more than once. Send this output before you stop one.");
    });'
else echo "  pm2 is not installed."; fi
line "Stockfish running" "$(pgrep -xc stockfish || true) (1 is normal during and just after chess)"
line "Code and packages" "$(size "$here")"
line "Database" "$(du -ch ./*.db ./*.db-wal 2>/dev/null | tail -1 | cut -f1)"
line "Backups" "$(size backups) in $(find backups -type f 2>/dev/null | wc -l) files"
line "Bot logs" "$(size "$pm2_dir/logs")"
copies=$(find / -xdev -name package.json -not -path '*/node_modules/*' -not -path '/proc/*' -exec grep -l '"name": "arena-bot"' {} + 2>/dev/null | grep -vxF "$here/package.json")
[ -n "$copies" ] && { echo "  Other copies of the bot. They can hold an old database, so look before deleting:"; echo "$copies" | sed 's|/package.json$||; s|^|    |'; }

echo; echo "== Can be removed with: bash check.sh --clean"
line "npm downloads" "$(size "$HOME/.npm/_cacache")"
line "apt downloads" "$(size /var/cache/apt/archives)"
line "System logs (100 MB stay)" "$(size /var/log/journal)"
line "Bot logs over 10 MB" "$(big_logs | wc -l) files"
line "Old backups" "$(old_backups | wc -l) files"

echo; echo "== Largest folders"
du -xm --max-depth=3 / 2>/dev/null | sort -rn | awk '$1>=50 {printf "  %6d MB  %s\n", $1, $2}' | head -15
echo; echo "== Largest files"
find / -xdev -type f -size +50M -printf '%s %p\n' 2>/dev/null | sort -rn | head -10 | awk '{m=$1/1048576; $1=""; printf "  %6d MB %s\n", m, $0}'
echo; echo "Nothing was changed."
