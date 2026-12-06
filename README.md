# Active Management

Financial & logistics admin app for the Active community: events (sport sessions, tournaments, …), their income
and expenses, general overhead costs, and dashboards with profit per event, month and year. Amounts are in RON.

The same code can run for other businesses: each runs its **own copy** (own container, domain and database), set up
as described in [Setting up a copy for another business](#setting-up-a-copy-for-another-business).

## Stack

- **Backend:** Node.js ≥ 22.13 + Express 5, SQLite via the built-in `node:sqlite` (no native build needed)
- **Frontend:** React 18 + Vite + Recharts
- **Data:** a single file, `data/active.db` (override with `DB_PATH`). Back it up by copying the file.

## Running

```bash
npm install
npm run seed      # optional: demo data + demo admin admin@active.local / active123
npm run dev       # API on :3001, web UI on http://localhost:5173
```

`npm run lint` checks the code (ESLint).

Where things are:

- `server/index.js` sets up the app; every API route is in `server/routes/` (one file per area: events, stock,
  payouts…), all mounted under `/api`. Logic shared by several routes is in `server/domain/`, and all the money
  maths (event profit, the split, funds, payouts, points) in `server/finance.js`.
- `server/db.js` is the database: the connection and `tx()` in `server/db/connection.js`, the schema and its
  migrations in `server/db/schema.js` (new migrations go at its end), stored settings in `server/db/settings.js`.
- `client/src/pages/` holds one file per page; the bigger pages keep their sections in a folder of the same
  name (`event/`, `settings/`, `payouts/`, `stock/`). Shared formatting is in `client/src/format.js`, the API
  call in `api.js` and hooks in `hooks.js`.

Production (one process serves the API and the built UI):

```bash
npm run build
PORT=3001 npm start          # set COOKIE_SECURE=true when served over HTTPS
```

On a fresh database the first visit asks you to create the first admin. There is no public sign-up: admins
create the other accounts in **Settings → Accounts** and pick a role for each:

- **Viewer** — sees everything (dashboards, events, payouts, stock…), changes nothing.
- **Editor** — manages events, money, stock and settings.
- **Admin** — everything, plus accounts and spreadsheet imports.

Accounts created before roles existed are admins. The server enforces the roles; the UI just hides what you can't use.

## How the numbers are calculated

- **Event profit** = participants × price − member prices + other income − organizing costs − benefits offered.
- **Saved discounts** and **free entries we pay for** (their venue part) don't reduce an event's profit: its fees
  count those people as paid in full, and the amount is spent from the **general community fund** once the event is
  finalized. Member prices and **one-off amounts** (typed by hand) are different: that money is simply never
  received, so it lowers the event's fee income.
  Free entries "as if they hadn't signed up" bring no fee and add no costs.
- **Member prices:** an event's price can include a *venue's part* per person (e.g. Hyrox: 50 RON, 40 to the venue).
  Everyone's venue part (participants × venue part) is an organizing cost; members — founders, people marked Premium,
  and anyone who has organised an event — pay only the venue part, so a Hyrox standard payer leaves 10 RON and a member 0.
  Each sport has default prices (Settings → Sports) that new events start with. Past Hyrox sessions recorded as
  people × 10 were converted once to people × 50 with 40 a person to the venue (same profit).
  Expense categories are tagged *organizing* (venue, trainers…) or *benefit* (drinks, food, prizes…);
  products taken from stock always count as benefits, at price × quantity (price frozen when used).
- **Profit split** — default in Settings, overridable per month on the Payouts page:
  - 50% reinvested in the community: ⅓ to the general community fund, ⅔ to the event's sport fund.
  - 20% founders, split equally between people marked as founders.
  - 30% organisers, shared each month in proportion to points: organisers/co-organisers of that month's
    finalized events, plus standalone contributions (partnerships, promo events…).
  - Points come from the points table (Settings → Points table); each event picks an activity from it.
  - An event's points are an **estimate** during its month (time points + its own profit's points). When the month
    is over — automatically on the 1st (hourly check), or with *Calculate / Recalculate* in the Points review on the
    Payouts page — each finalized event's profit points are multiplied by month's profit ÷ profit of the events that
    made one, and frozen. Losses therefore lower everyone's profit points; time points and points set by hand don't
    change. A later change to the month marks it *out of date* until recalculated.
  - Losses are split the same way (they reduce the funds).
- Only **finalized** events count. Events start as *live*; their share shows as "pending" until finalized.
- Transactions not tied to an event are **fund movements**: spending = reinvestment from the general fund
  or a sport fund; income (e.g. donations) is added to that fund directly, without splitting.
- **Vouchers** (prizes won at events) are a fixed value, or a % off a *training session* (an event with
  “Training session” ticked). A % voucher is valued only when it's used at a training of its sport: that % of what
  the person pays there is spent from the sport's fund, so the person pays less but the training's profit is unchanged.
  The amount follows the training's price and the person's discount there.
- **Partner prizes** (Partners page, and on each event) record what partners give — e.g. rackets from a padel club.
  They're not our money, so they never count in any profit, fund or payout; their estimated value is only shown.
- Everything is attributed to the event's date (month). Money is stored as integer bani.
- In the DB, status `planned` = Live and `completed` = Finalized.

## Importing the spreadsheet data

The structured data from the Act!ve sheet lives in `data/import/` and is **not in git** (the repo is public).
Copy it to the server separately, then:

```bash
npm run import:sheet -- data/import/sheet-2026.mjs --check   # compare with the sheet's daily balances only
npm run import:sheet -- data/import/sheet-2026.mjs           # import (needs the first admin account to exist)
```

It creates the founders, any missing sports/categories, the events (past ones finalized, the rest live)
and fund movements as one import that can be undone from the Import page. Running it twice is refused.

## Events from the padel and hikes apps

Tournaments created in the padel app (padel.activetimisoara.ro) and hikes, via ferratas and general events (member
events too) from the events site (events.activetimisoara.ro) become events here automatically. Both apps push every change to
`POST /api/integrations/events` with a shared secret; the mapping is in `server/sync.js`.

- Created as live events (hike drafts too, noted as drafts); nothing dated before `SYNC_FROM` (default 2026-11-04).
- Padel: name, date, entry fee, confirmed players, type and level (in the notes); sport Padel. No location or venue part.
  Its sign-up list becomes the event's attendees. Everyone who leaves it is kept as **dropped out** (paid or not), on
  the day padel says they withdrew, noted when a padel admin took them off; someone who'd paid waits for "keep or
  refund", someone who paid nothing has nothing to keep. Drop-outs can also be added by hand on any event.
- Hikes: title, dates, destination, confirmed participants, price (hike: entry fee + accommodation, with the
  accommodation as the venue part; via ferrata: its total price); sport Hiking, kind of event Day hike /
  Weekend at a cabin + hike / Via ferrata. Drafts too. Not the hike's notes or description (they're for participants).
  General events: their event type, entry fee, meeting point and times.
- Both apps send their sign-up lists (everyone signed up, friends and waiting list too; ticked paid when confirmed)
  and who pulled out (from padel's withdrawals / the events site's sign-up history), so the attendees and drop-outs
  here stay in step. The money still uses the confirmed count.
- Later changes only update the fields that changed in that app, so corrections made here are kept.
  Finalized events are never changed. Cancelled or deleted there → cancelled here (never deleted).
- Nightly, both apps send every event from 7 days ago on again (and the events site every one still running), and
  padel sends the ids it still has (`POST /api/integrations/events/known`): live padel events it no longer has are
  cancelled here, in case a delete push was lost.
- The event page links back to the tournament / hike.

Setup — one secret shared by the three apps (e.g. `openssl rand -hex 32`):
- here, in the server's `.env`: `INTEGRATION_TOKEN=<secret>`
- padel backend and hikes app `.env`: `MANAGEMENT_SYNC_URL=https://management.activetimisoara.ro/api/integrations/events`
  and `MANAGEMENT_SYNC_TOKEN=<secret>`

Then `docker compose up -d` in each app. Without these settings, nothing is sent and the endpoint refuses pushes.

## Deploying with Docker + Traefik (management.activetimisoara.ro)

The app ships as a Docker image (`Dockerfile`) and a compose file with Traefik labels (`docker-compose.yml`).
The database lives in the `active-data` Docker volume.

```bash
# 0. DNS: an A record for management.activetimisoara.ro pointing at the server.

# 1. Find your Traefik settings (run on the server)
docker network ls                                  # the network Traefik is attached to, e.g. "traefik" or "proxy"
docker inspect <traefik container> | grep -iE "entrypoints|certresolver|acme"
#    → HTTPS entrypoint name (often "websecure") and certificate resolver name (often "letsencrypt")

# 2. Get the code (one time)
sudo git clone https://github.com/BatrinutSilviu/ActiveManagement.git /opt/active-management
cd /opt/active-management

# 3. If your values differ from the defaults (traefik / websecure / letsencrypt), put them in a .env file:
#    TRAEFIK_NETWORK=proxy
#    TRAEFIK_ENTRYPOINT=websecure
#    TRAEFIK_CERTRESOLVER=letsencrypt

# 4. Build and start
sudo docker compose up -d --build
sudo docker compose ps                               # should become "healthy"
sudo docker compose logs -f                          # Ctrl+C to stop following

# 5. Open https://management.activetimisoara.ro and create the first admin account.

# 6. Import the spreadsheet data (file is not in git — copy it from your computer first)
scp data/import/sheet-2026.mjs you@server:/tmp/      # on your computer
sudo docker exec active-management mkdir -p /data/import
sudo docker cp /tmp/sheet-2026.mjs active-management:/data/import/ && rm /tmp/sheet-2026.mjs
sudo docker exec active-management node --disable-warning=ExperimentalWarning \
  server/scripts/import-sheet.js /data/import/sheet-2026.mjs

```

Backups: the app backs the database up by itself every 2 days into `/data/backups` (on the `active-data`
volume), keeping the last 30; the deploy script adds one before every update. On top of that, the server's
ops jobs (in the padel backend repo's `ops/`) back it up daily with the other apps and copy it, encrypted,
to Backblaze. Admins see them in
Settings → Backups, can back up now and download any of them — keep a copy off the server now and then.
Change the schedule with the `BACKUP_EVERY_DAYS` / `BACKUP_KEEP` environment variables.

Updating later: automatic — see "Automatic deployment" below. Manually: `git pull && docker compose up -d --build`.

## Setting up a copy for another business

Every business gets its own copy of the app: its own container, domain and database file, on this server or
another one. Nothing is shared between copies, and every copy runs the same code.

**What a business is** (stored in its database, set at first-run setup):
- **Kind of business**: *Community* (like Active: events, sport funds, profit split, points…) or *Practice*
  (e.g. a therapist doing home visits: sessions with patients and the money). It decides the starting data
  (sports or services, categories), what things are called (Events / Sessions, Sports / Services…), and which
  parts of the app are on to begin with. It's chosen once and stays.
- **Settings → Business** (admins): name, subtitle, colour, currency, number format, website, and which parts of
  the app are on: payouts & points, sport funds page, vouchers, partners, stock, spreadsheet import, server status
  page, events pushed from other apps, public calendar. A part that's off disappears from the menu and its API
  routes answer 404.
- Active's database (made before this existed) is set up as Active automatically: a community with every part on.

**A practice** (e.g. a physiotherapist doing home visits) gets, instead of community events:
- **Patients**: contact details, address (with a map link), a general "about" note, and dated notes. Notes are
  stored like the other data (not encrypted); only accounts of that copy can read them.
- **Sessions**: patient, service, date and time, address (the patient's by default), price, and status
  scheduled / done / cancelled, shown as a weekly schedule. A session can be paid with a **package**
  (e.g. 10 sessions for a price): it then has no price of its own, and the package shows sessions done / booked / left.
- **Invoices & receipts**: only recorded (number, date, amount, patient, which sessions or packages they cover),
  never sent anywhere. The next number is suggested from the last one. The **paid** tick adds an income
  transaction on the day it was paid; unticking removes it. That transaction can only be changed through its invoice.
- **Money is counted when it's paid**: the dashboard shows each month's money received, costs (from Transactions),
  profit and sessions done; what's **not billed yet** (sessions done outside a package, and packages, with no
  invoice or receipt) and **billed but not paid**; past sessions still marked scheduled; and packages nearly used up.
- Settings → Services sets each service's default price; Transactions holds the other income and costs.
- **Kilometres** (its own switch, *trips*): for each working day, the road from a start address through the day's
  visits (its sessions in time order: the patient's address, or the practice location's) to a finish address, and the
  km driven, worked out from the map. The day's stops can be changed before saving; start and finish addresses can be
  saved and picked with one tap, and a day starts from the last day's. Addresses are found with OpenStreetMap's
  geocoder (Nominatim, one request a second, each address kept so it's asked for once) and the road distance comes
  from OSRM's public server; only addresses are sent, never names. `GEOCODER_URL` / `ROUTER_URL` point them elsewhere.

**Setting up a new copy** (with Docker + Traefik, as for Active):

```bash
# 0. DNS: an A record for the new domain pointing at the server.
# 1. Get the code into its own folder
sudo git clone https://github.com/BatrinutSilviu/ActiveManagement.git /root/Projects/kineto-management
cd /root/Projects/kineto-management
# 2. Its settings: copy the example and set APP_NAME, APP_DOMAIN and COMPOSE_PROJECT_NAME (all different from
#    the other copies on this server), plus the Traefik values if they differ.
cp .env.example .env && nano .env
# 3. Build and start
sudo docker compose up -d --build
sudo docker compose ps                     # should become "healthy"
# 4. Open https://<APP_DOMAIN>: it asks for the business (name, kind, currency) and the first admin account.
```

Updating it: `git pull && docker compose up -d --build` in its folder, or install a copy of
`deploy/server-deploy.sh` with its own `APP_DIR` and `CONTAINER` (= `APP_NAME`) set at the top or in the
environment, and call that from a deploy job. Backups work the same as for Active (every 2 days into `/data/backups`
on that copy's volume); add the copy to the server's off-site backup job too.

## Automatic deployment (GitHub Actions)

Every push to `main` runs `.github/workflows/deploy.yml`: build check, then SSH to the server, which runs
`/root/deploy-activemanagement.sh`. On Active's server that is a short wrapper that deploys every copy there, one
after the other: Active (`/root/Projects/ActiveManagement`) and Kidokinetiq (`/root/Projects/kidokinetiq`,
admin.kidokinetiq.ro). For each it runs `/root/deploy-app.sh` (a copy of `deploy/server-deploy.sh`) with that
copy's `APP_DIR` and `CONTAINER`, which backs up the database (last 10 kept in `/data/backups` inside the
container), pulls, rebuilds, and fails the run if the app isn't healthy. To add a copy, add a line to the wrapper,
and add it to the ops jobs (nightly + off-site backup, watchdog, error scan, metrics) in the padel backend repo's `ops/`.

One-time setup:
1. Create a key for GitHub: `ssh-keygen -t ed25519 -N "" -C github-actions-deploy-activemanagement -f ~/.ssh/github_actions_activemanagement`
2. On the server, append to `/root/.ssh/authorized_keys` (one line, with the contents of the `.pub` file):
   `command="/root/deploy-activemanagement.sh",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty ssh-ed25519 AAAA… github-actions-deploy-activemanagement`
3. In GitHub → repo → Settings → Secrets and variables → Actions, add `VPS_HOST`, `VPS_USER` (root) and
   `VPS_SSH_KEY` (the private key file's full contents).
