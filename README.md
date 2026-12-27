# Arena Bot

A Discord bot with its own website for 1v1 **Chess** and **Ludo** matches and staff-run **PUBG** tournaments. TypeScript, Node.js, discord.js, Express, WebSockets and SQLite.

> **Discontinued.** This project is no longer run or developed. The code is public for learning and as a portfolio project. It can handle stakes and real payments, which is gambling in many places. To use it only for free matches, set `STAKES_USD=0` and leave `LTC_ADDRESS` empty. See [Before using real LTC](#before-using-real-ltc).

## Highlights

- **Live games in the browser:** Chess and Ludo over WebSockets. The server checks every move, and Ludo dice can be verified after the match.
- **Discord as the interface:** matchmaking, private match threads, wallet, profiles, leaderboards and staff tools, all with buttons and forms.
- **Double-entry ledger:** every balance change is one transfer between two accounts, in whole numbers, and is audited.
- **Litecoin payments:** invoices, transaction checks on the blockchain and confirmations. The server never holds a private key.
- **Fair play:** second-account signals, a Stockfish comparison for chess, and staff review instead of automatic bans.
- **Admin panel:** players, matches, payments, referrals, reports, CSV export and backups.
- **Tests:** 68 automated tests for the money, the games, Discord and the admin panel.

| Folder | Contents |
|---|---|
| `src/` | Ledger, payments, matches, fraud checks, reports |
| `src/discord/` | Bot, buttons, cards, channel setup |
| `src/web/`, `public/` | Web server, match pages, admin panel |
| `test/` | Tests: `npm test` |

## Requirements

Node 22 or newer. On Debian or Ubuntu:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt install -y nodejs
```

## Try it without Discord

```bash
npm install
npm run demo -- ludo
```

Open the two printed links in two different browsers. Use `chess` instead of `ludo` for chess.

## Set up

1. Install Node 22 or newer (see Requirements above). An older Node makes `better-sqlite3` abort with no message.
2. Create an application at https://discord.com/developers/applications and copy the bot token. No privileged intents are needed.
3. Invite it with the `bot` and `applications.commands` scopes and these permissions: Manage Channels, Manage Roles, View Channels, Send Messages, Embed Links, Attach Files, Manage Messages, Pin Messages, Manage Threads, Create Private Threads, Send Messages in Threads.
4. Copy `.env.example` to `.env` and fill in `DISCORD_TOKEN`, `GUILD_ID` and `PUBLIC_URL`.
5. For deposits, copy a Litecoin address from a wallet only you control and run `npm run address -- YOUR_ADDRESS`. Do not use an exchange's deposit address. A real address needs `--real` at the end; the bot then starts a new database, so test balances never become real money.
6. Run `npm start`, then `/setup` in your server. Give the Arena Staff role to your reviewers.

In production, put the site behind HTTPS (Caddy or nginx), set `TRUST_PROXY=1`, run one copy only, and back up the database file.

## Money

- Balances, stakes and prizes are in dollars. Payments are in Litecoin, at the live price (litecoinspace.org, Coinbase and Kraken; real money needs two that agree).
- **You carry the price risk.** Players are owed dollars while your wallet holds LTC. If LTC falls, the same coins pay out less, so keep a reserve.
- **Deposit:** the player enters dollars and gets a private channel with an invoice: your address, an exact LTC amount and 60 minutes to pay. After paying, the player must submit the **transaction ID**. The bot checks on the blockchain that it pays your address, fits this invoice, is newer than it and was never used before. If it does not match, the player gets 10 more minutes, once per deposit. The balance is added after 3 confirmations (`DEPOSIT_CONFIRMATIONS`), about 8 minutes. Nothing is added without a transaction ID, except by staff. A payment to a cancelled or closed deposit goes to staff.
- Payments to one shared address are public, so anyone could copy a transaction ID. Every invoice therefore has a slightly different amount, and a payment only fits its own invoice. A late payment goes to staff. **If less or more arrives than asked,** exactly the paid value is added. Payments under `MIN_DEPOSIT_USD` are not added. The amount then no longer shows who paid, so staff decide if another player also has an unpaid deposit, or if it is worth more than `AUTO_PARTIAL_USD` (50) and not within 10% of what was asked. Do not send your own LTC to the deposit address, because it could be taken for a player's payment. Ask for proof from the wallet before crediting it.
- **Approve and Reject:** staff can decide any unfinished deposit or withdrawal by hand, in the panel or in the staff-only channels `#deposit-requests` and `#withdrawals`, where each one gets a card. Players do not see these buttons. Approving a deposit adds the money at once without a blockchain check, so look in your own wallet first. Approving a withdrawal only records it: send the LTC yourself first. The transaction ID is optional in both.
- **Withdraw:** the LTC amount is fixed when the player asks, and a private channel opens. Staff send exactly that amount from the wallet, then press **Approve**. The server never holds a private key.
- Each player can have one unfinished deposit and one unfinished withdrawal. Payment channels are removed a day after they finish, or when the player opens the next one. The records stay in the database.
- Settings: `STAKES_USD`, `MIN_DEPOSIT_USD`, `MIN_WITHDRAW_USD`, `INVOICE_MINUTES`. The older `STAKES`, `MIN_DEPOSIT`, `MIN_WITHDRAW`, `LTC_CONFIRMATIONS` and `LTC_XPUB` are no longer used.
- Every movement is double-entry. The daily report and each start check the whole ledger.

## Match pages

Players can reopen a finished match in the same browser and step through its moves. Seven days after it ends (`MATCH_DAYS`), its page, its moves and its private Discord thread are deleted. The result, stake and payout stay, because balances, leaderboards and fraud checks need them. Matches on hold are kept until staff decide.

## PUBG tournaments

PUBG runs outside this website, so staff host the room and enter the result.

1. Staff run `/tournament` with a title, mode, map, start (such as `2h`), entry fee and prizes. It appears in `#tournaments`, and a control card in `#pubg-staff`.
2. Players press **Join**. The fee is held until the end, and they can leave until joining closes 15 minutes before the start.
3. Create a custom room in PUBG and press **Send room**. Only players who joined can see the ID and password.
4. After the match, players send screenshots with `/result`. They can be faked, so rely on what your own host saw.
5. Press **Enter results** and write one line per player or team, best first: slot number, then kills. Check the card, then **Approve and pay**. This cannot be undone.

Everyone is refunded if you cancel, if too few join, or if no room is sent within an hour of the start. In duo and squad, one player pays for the team and receives its prize. Prizes are what you promised, not a share of the fees, so you pay the difference if the fees do not cover them. Check PUBG's rules for paid tournaments and your local law.

## Run it all the time, and update it

```bash
bash update.sh
```

This backs up the database, downloads the newest code, installs it, and runs the bot in the background with pm2, also after a reboot. Use the same command for every later update. See the log with `pm2 logs arena`.

**Server slow or full?** `bash check.sh` shows what uses the processor, memory and storage. It changes nothing. `bash check.sh --clean` removes download caches, system logs over 100 MB and all but the last 5000 lines of bot logs over 10 MB. It never touches backups, the database, `.env` or running programs.

After an update, run `/setup` in Discord once to add new channels and refresh buttons and names. It keeps names you changed yourself.

`/setup` also sets the permissions of the bot's own channels, and leaves rules for other roles and channels it did not make alone:

| Channels | Players | Arena Staff |
|---|---|---|
| rules, wallet, play, results, leaderboards | Read | Read |
| announcements | Read | Write, ping everyone |
| chat | Write, no pictures or link previews | Write, delete messages |
| commands, media, help | Write, send pictures | Write, delete messages |
| Staff section | Hidden | Read and write |
| Deposit and withdrawal channels | Only their own | Read and write |

**Channel backup:** `/setup` first saves every channel to `backups/` and sends the administrator the file. If that fails, nothing is changed. `/backup` does only this. The file has names, sections, order, topics, permissions and the newest 200 messages of each text channel, but no pictures, threads or voice chats. Discord sends other people's text only if **Message Content Intent** is on in the Developer Portal. `/restore` takes such a file, makes deleted channels again and puts names, order and permissions back. It deletes nothing and does not post old messages. Run `/setup` afterwards.

## Referrals

Players press **Invite friends** in `#wallet` (or use `/invite`) to get their code. A new player enters it within 7 days of accepting the terms. Everything is saved in the tables `referrals` and `referral_codes`.

1. **Staff get a card at once.** To ask for more first, set `REFERRAL_DEPOSIT_USD` (such as 0.5) or `REFERRAL_MATCHES` (such as 3). Matches against the inviter, against others the same person invited, or shorter than a minute do not count.
2. **The bot checks for a second account:** same browser, same internet address, same withdrawal address, age of the Discord account, staked matches against the inviter, fraud flags, many invites in a day, and earlier rejected invites.
3. **Staff decide** in `#referrals` or the panel. Only then $0.25 (`REFERRAL_BONUS_USD`) is added to the inviter, from the fees you earned. Nobody can approve their own referral.

**First deposit bonus:** an approved new player also gets 5% extra on their first deposit (`REFERRED_DEPOSIT_PERCENT`, 0 turns it off). It must be their first deposit ever, made after entering the code. If they deposit before staff decide, it is added at the approval. There is no upper limit unless you set `REFERRED_DEPOSIT_MAX_USD`. The bonus can be withdrawn like other balance, so read the notes on the withdrawal card before you pay someone who deposited and hardly played.

No check proves that someone is a different person. A second phone with its own mobile data looks real. The same internet address alone is not proof either, because families and mobile networks share one. Browser and internet address are only known after someone opened a match page, so a brand-new player usually shows them as unknown. Without a deposit, second accounts cost nothing, so staff should talk to the new player before approving.

## Player database

**Add money** and **Take money** change a balance. Each needs a reason, which is saved in the admin log. **Remove user** deletes the name, safekey, note and balance. Finished matches and payments stay under "Removed player", because other players' results and the ledger need them. The person can join again as a new player, so use **Freeze** for a ban.

The panel's **Players** page lists each user with user ID, safekey, balance, record and status. Open a player for full history, linked accounts (same browser or IP), a staff note and **Remove user**, or export everything as CSV. The same rows are in the database as a view: `SELECT * FROM players;`

Safekeys are stored as a hash, so the panel shows only the last 4 characters. If a player loses theirs, use **Issue new safekey**: the new key is shown once.

Balance you add by hand is not backed by a deposit. It is handy on testnet. On mainnet you must cover it with your own money.

## Admin panel

A server administrator runs `/admin` in Discord to get a one-time link. The panel shows activity, held payouts, deposits, withdrawals, recoveries, matches and players. It can pay, refund, cancel, freeze, reset a safekey, download a backup and clear the database. Every action is written to the admin log. Treat downloaded backups as private.

**Clear database** removes players, balances, matches and history. It saves a copy in `backups/` first, and keeps channel settings, frozen players and the admin log. It refuses while matches or tournaments are open. On mainnet it also refuses while players have a balance or anything is pending. To restore, stop the bot, replace the database file with the backup, delete its `-wal` and `-shm` files, and start again.

## Safekey

A player without a safekey gets one by DM when they accept the terms, or with their next deposit. If their DMs are closed, it is shown once in a private reply instead. They can also press **Safekey** in `#wallet`. Only a hash is stored. Players should save it outside Discord, because someone who loses the account loses its DMs too. If they lose their Discord account, they press **Recover a lost account** from a new one. The balance moves after 24 hours (`RECOVERY_HOURS`). Until then the old account is paused, and it can object, which sends the case to staff. Frozen accounts cannot be recovered. After updating from an older version, run `/setup` again to refresh the wallet buttons.

## Fraud checks

| Signal | Score |
|---|---|
| Same browser used by both players | 100 |
| Same IP address used by both players | 60 |
| Same pair plays 5+ staked matches in 24 hours | 30 |
| One of that pair wins 80% or more | 40 |
| Winner's chess moves match the engine | 70 |
| Loser's chess moves match the engine | 10 |
| Loss after fewer than 8 actions | 35 |
| Discord account under 7 days old | 20 |

At 60 or more the payout is held for staff. Change it with `FRAUD_HOLD_SCORE`.

### Chess engine check

Stockfish looks at every position while people play, in the background and with the lowest priority. `update.sh` installs it. Without it, the bot runs as before and only this check is off.

- **What counts:** moves after the first 8 of each side, where there was a real choice and the game was not decided. Taking back, only moves and learned openings are left out.
- **What is suspicious:** nearly always the engine's first choice, and almost no winning chance given away. One match is enough only with 22 or more such moves. Otherwise the last matches, at least three, are taken together.
- **What happens:** staff get an alert in `#fraud-alerts`, and the payout is held if the winner is suspected. Nobody is banned automatically. If the loser is suspected, the honest winner is paid. Even move times are mentioned in the alert, but never raise one alone.
- **Practice matches** count too, but there is no payout to hold.
- **How the limits were chosen:** 348 real Lichess games (546 of the 696 sides were rated 2000 or more), none of which is flagged. In simulated runs of 15 matches, a strong honest player was flagged in fewer than 0.1% of runs, and someone who takes every move from an engine was found after about 5 matches. The games were mostly slower than 5+3, where people play better. If you set `CHESS_MINUTES` much higher, be more careful with alerts.
- **What it cannot see:** someone who uses an engine only for a few moves, or a weak engine. That looks like a strong person, so the check stays quiet instead of accusing honest players.

## Before using real LTC

Staked Ludo is gambling in most countries, and staked chess is in some. Holding players' coins can also need a licence, and Discord bans illegal gambling. Get legal advice for your country and your players' countries first. The 18+ button is a self-declaration, not an age or location check.

## Emojis and pictures

The drawings are in `assets/`. On its first start the bot uploads the emojis to itself (names start with `digi_`), so the server needs no emoji slots. To replace one, change its PNG, delete the old one under **Emojis** in the Discord Developer Portal, and restart. `assets/draw.cjs` draws all of them. Discord allows no custom emojis in channel names, footers and forms.
