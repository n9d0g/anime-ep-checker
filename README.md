# Anime Episode Checker

Checks **Crunchyroll**, **Netflix**, or **Disney+** for newly available anime episodes and sends Discord alerts when an episode drops. Manage tracked shows through a small admin CMS on Cloudflare Workers.

## How it works

```mermaid
flowchart LR
  Admin[Cloudflare admin] -->|GitHub Contents API| Shows[shows.json]
  Cron[GitHub Actions cron] --> Shows
  Cron --> CR[Crunchyroll API]
  Cron --> NF[Netflix Shakti API]
  Cron --> Reddit[Reddit search]
  Cron --> State[state.json]
  Cron -->|bot message| Discord[Discord channel]
  Cron -->|dashboard| Watching[#watching channel]
  Cron -->|Google Calendar| Calendar[Google Calendar]
  Admin --> MAL[MyAnimeList API]
  Cron --> MAL
```

1. **GitHub Actions** is triggered every **5 minutes** by an external cron (see [Reliable polling](#reliable-polling) below). A cheap gate skips install and provider checks unless a show is in its **drop window** (5 minutes before expected drop through 90 minutes after; then about every 30 minutes if still missing).
2. Inside the window, the checker runs about every **5 minutes** and calls `pnpm episodes`.
3. Each show uses **Crunchyroll, Netflix, or Disney+** (not multiple).
4. On first run for a show (inside a window), it **baselines** the current episode (no alert).
5. When the expected episode becomes available, it posts to **Discord** (notification-friendly message with MAL cover thumbnail, episode metadata, and Watch / r/anime / MAL link buttons) and updates [`state.json`](state.json).
6. If an episode is **late** (15+ min past expected), it sends a one-time **still waiting** Discord message. When AniList shows the episode already broadcast in Japan, the message says **provider lag** instead.
7. Each run also refreshes a **#watching dashboard** (MAL progress + next drops) and syncs **Discord Scheduled Events** for upcoming episodes.
8. The **Cloudflare admin** edits `shows.json` in your repo.

## Schedule model

Each show uses a weekly schedule:

| Field               | Meaning                                                                            |
| ------------------- | ---------------------------------------------------------------------------------- |
| `provider`          | `crunchyroll`, `netflix`, or `disney`                                              |
| `mode`              | `finite` (season with end) or `ongoing` (no end)                                   |
| `startAt`           | When the anchor episode(s) should drop (**stored UTC**, entered as **JST** in CMS) |
| `startEpisode`      | Episode number that `startAt` refers to                                            |
| `episodeCount`      | Total episodes (finite only)                                                       |
| `premiereBatchSize` | Episodes that drop on day 1 (default `1`)                                          |
| `breaks`            | Optional `[{ afterEpisode, weeks }]`: later episodes drop `weeks` weeks later      |
| `malId`             | Optional MyAnimeList anime ID for the Discord MAL button                           |
| `redditSearchTitle` | Optional slug override for r/anime discussion search                               |

After the premiere batch, each following episode is expected **7 days** later, with two adjustments for breaks:

- **AniList airing schedule:** for shows with a `malId`, the checker saves AniList's per-episode broadcast times in `state.json` (`airingSchedule`, refreshed about once a day and during drop windows/late slots; the first 200 episodes). When AniList has a time for the premiere batch's last episode, the drop is AniList's time for the episode plus the show's offset from broadcast, so a gap in the broadcast shifts later drops; an episode AniList hasn't listed yet continues weekly from the last one it has. The offset is the weekly time minus AniList's time for that last premiere episode, kept within a week (from a day before broadcast to six days after), so a configured start that sits whole weeks after the broadcast premiere still lines up. If a provider really is a week or more behind broadcast, add a break after episode `startEpisode − 1` for the extra weeks. Without AniList data the weekly formula applies.
- **Manual breaks:** `schedule.breaks` (added with **Add break** in the admin) shift drops on top of the weekly formula: every episode after `afterEpisode` drops `weeks` weeks later, earlier episodes are unchanged, and several breaks add up. A manual break and an AniList gap after the same episode are the same pause, so it counts once, for the longer of the two; a break added before AniList listed the gap stops adding weeks once AniList catches up. **Add break** warns when AniList already shows a gap there; confirming saves the break with `onTopOfAniList: true`, which always counts in full.

Discord alerts still display times in **Eastern Time (EST/EDT)** even though schedules are entered in **Japan Time (JST)**.

### Drop-window polling

| Phase     | When                               | Cadence                                                       |
| --------- | ---------------------------------- | ------------------------------------------------------------- |
| **Idle**  | Before T-5m                        | Cheap gate only (no provider calls)                           |
| **Dense** | T-5m → T+90m                       | Full check about every **5 minutes** (external cron dispatch) |
| **Late**  | After T+90m, episode still missing | Full check about every **30 minutes** until found             |
| **Done**  | Episode found                      | State advances; show leaves the window until next ep          |

### Announced breaks

The checker also reads each show's official news for an **announced break** (a studio delay, broadcast pause or recap special):

- **When:** at each drop and every 6 hours for a day after it (a break for next week is often announced the day the episode broadcasts); once a day in the 3 days before the next drop; and once that drop is past still waiting, every 30 minutes for a day, then daily until the episode shows up.
- **Dashboard:** each #watching card shows **Break news**: when the last successful check ran ("none announced"), **Not checked yet**, or the ⚠️ announced break.
- **Sources:** the show's official site (AniList's **Official Site** link, or **Official news URL** in the admin when the news page lives elsewhere) and the last 7 days of [Anime News Network](https://www.animenewsnetwork.com/) news headlines. X/Twitter isn't read.
- **Reader:** keyword matching, with no outside service or key (GitHub Models, the first reader, was retired). On the official page, a break word (延期, 放送休止, 休止, 振替, 特別編, 総集編, お休み) must share a line or sentence with the next episode's number (第6話, #6) or its broadcast date (11月6日); the first later date after it is the new date, else TBA. An ANN headline counts when it has a break word, an anime/episode word and one of the show's titles, and was published after the last drop. Notices that only say "放送休止のお知らせ" without the episode or date in the news list aren't caught: set **Official news URL** to a page that lists the full notice if that happens.
- **Alert:** one Discord message per (episode, new date). A changed date alerts again. Drop times, Calendar and Discord events don't move until you add the break.
- **Failures:** an unreadable official page or ANN feed only adds a warning to the Actions run; the check is retried at the next scheduled time.

### Return announcements

An **On hold** show whose broadcast itself is suspended (not one you simply paused) can be marked **Awaiting return** in its On hold sheet. The checker then reads its news for a **return announcement**:

- **When:** once a day while any show is awaiting return, and straight away after you mark one.
- **Sources:** the last 7 days of ANN headlines, plus the **Official news URL** you set when marking it (for One Piece, `https://one-piece.com/news/index.html?category=anime`). AniList is only used to turn a month or season the news already gave into an exact date: it fills placeholder dates through a hiatus, so it never alerts on its own.
- **Reader:** a return word (放送再開, 配信再開, 再開決定, 再始動, returns, resumes, back on air…) and an anime word, with films, live-action, Netflix, games, stage, merch, collabs and events left out. On the official page the anime word may be the category line under the headline; an ANN headline must also name the show.
- **Alert:** one Discord message per new date, from TBA to a month or season to an exact date to a moved date; vaguer news after a dated one stays silent. It also shows in the Watching inbox. Nothing moves until you move the show back to Watching, which ends the checks.

GitHub’s built-in `schedule` on `check-episodes.yml` is kept as a backup but is often throttled to ~hourly on free/public repos. Use [Reliable polling](#reliable-polling) for actual 5-minute cadence during drop windows.

### Reliable polling

GitHub Actions alone does not reliably fire every 5 minutes. Use an external cron (e.g. [cron-job.org](https://cron-job.org)) to call `workflow_dispatch` on **Check anime episodes**:

1. Create a **fine-grained PAT** on GitHub with **Actions: Write** (and **Contents: Read** if required) scoped to this repo only.
2. Store the PAT in the cron service only — do not commit it to the repo.
3. Create a job that runs every **5 minutes** and sends:

```http
POST https://api.github.com/repos/<owner>/<repo>/actions/workflows/check-episodes.yml/dispatches
Authorization: Bearer <PAT>
Accept: application/vnd.github+json
Content-Type: application/json

{"ref":"main"}
```

4. Each dispatch runs the **gate** job first (shell only, no marketplace actions). Outside drop windows it exits in seconds and skips the full check. Inside a window, or when the plan-to-watch cadence is due, the **check** job runs `pnpm episodes`.

If **Check anime episodes** is slow or fails at **Getting action download info** / **Service Unavailable**, that is a GitHub Actions marketplace outage—not the checker. Skip ticks on the gate job do not use marketplace actions and should still finish in seconds; full checks may retry on the next cron tick.

5. To force a full check outside any window, use **Actions → Check anime episodes → Run workflow** and enable **force**.

## Setup

### 1. Discord bot

1. Create an application at [Discord Developer Portal](https://discord.com/developers/applications)
2. Add a **Bot** and copy the token → `DISCORD_BOT_TOKEN`
3. Enable **Message Content Intent** if needed for your server setup
4. Invite the bot with these permissions in your server:
   - Send Messages, Embed Links, Manage Messages (pin dashboard)
5. Create channels and copy IDs:
   - Episode alerts → `DISCORD_CHANNEL_ID`
   - Watching dashboard → `DISCORD_WATCHING_CHANNEL_ID`

Optional fallback: a legacy webhook via `DISCORD_WEBHOOK_URL` (no dashboard).

Discord is **outbound only** (checker posts alerts and updates `#watching`). You do not need an Interactions Endpoint URL or admin Worker Discord secrets.

### 2. GitHub Actions secrets

| Secret                        | Value                                                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `DISCORD_BOT_TOKEN`           | Discord bot token                                                                                                           |
| `DISCORD_CHANNEL_ID`          | Channel ID for episode alerts                                                                                               |
| `DISCORD_WATCHING_CHANNEL_ID` | Channel ID for the watching dashboard                                                                                       |
| `DISCORD_WEBHOOK_URL`         | Optional webhook fallback                                                                                                   |
| `MAL_CLIENT_ID`               | MAL API client ID (dashboard progress)                                                                                      |
| `MAL_CLIENT_SECRET`           | MAL API client secret                                                                                                       |
| `MAL_REFRESH_TOKEN`           | MAL OAuth refresh token                                                                                                     |
| `NETFLIX_COOKIE`              | Logged-in `netflix.com` cookie string (for Netflix shows only)                                                              |
| `DISNEY_REFRESH_TOKEN`        | Disney+ refresh token (see §6; auto-rotated by the checker)                                                                 |
| `DISNEY_REGION`               | Optional Disney+ region (default `US`)                                                                                      |
| `GH_SECRETS_TOKEN`            | Fine-grained PAT with **Secrets: Read and write** on this repo (auto-updates `DISNEY_REFRESH_TOKEN` when Disney rotates it) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Full JSON key for a Google service account with Calendar access (see [Google Calendar sync](#google-calendar-sync))         |
| `GOOGLE_CALENDAR_ID`          | Calendar ID for your Anime Drops calendar                                                                                   |
| `DISCORD_DEPLOY_WEBHOOK_URL`  | Webhook for a separate **deploy** Discord channel; also gets GitHub outage posts (§2b)                                      |
| `REDDIT_CLIENT_ID`            | Reddit “script” app client ID (user post alerts; see [Reddit user post alerts](#reddit-user-post-alerts))                   |
| `REDDIT_CLIENT_SECRET`        | Reddit app secret                                                                                                           |
| `TMDB_READ_TOKEN`             | TMDB **API Read Access Token** (themoviedb.org → Settings → API), for each show's [platforms](#platforms)                   |
| `PUSH_TRIGGER_SECRET`         | Same value as the admin Worker's `PUSH_TRIGGER_SECRET`; lets drops update the App badge (see [App badge](#app-badge))       |

The workflow uses the default `GITHUB_TOKEN` to commit `state.json` updates.

### 2b. Discord deploy notifications

The admin deploy ([CI, deploys and releases](#ci-deploys-and-releases)) posts success or failure to a deploy Discord channel.

1. Create a webhook in your **deploy** Discord channel (not the episode-alerts channel).
2. Add it as GitHub secret `DISCORD_DEPLOY_WEBHOOK_URL`.
3. Add Cloudflare deploy secrets: `CLOUDFLARE_API_TOKEN` (Workers edit) and `CLOUDFLARE_ACCOUNT_ID`.
   Success messages include the version, branch, commit and a link to the admin. Failure messages name the step that failed and link to the run.

The checker posts to the same channel when GitHub is down. If a run's gate can't check out the repo (the runner couldn't reach github.com), it posts once that episode checks are paused, with a link to [GitHub status](https://www.githubstatus.com). The first run that gets through posts once that they've resumed. Each run decides from the previous run's checkout step. If the GitHub API doesn't answer either, it posts the outage anyway and stays quiet about the recovery, so a long outage can repeat the paused message.

### 3. Cloudflare admin CMS

The admin app lives in [`admin/`](admin/) and runs on [Cloudflare Workers](https://developers.cloudflare.com/workers/) via [vinext](https://github.com/cloudflare/vinext) (`vp dev` / `vp build`). Production is served at `https://anime.njil.dev` (custom domain in [`admin/cloudflare.config.ts`](admin/cloudflare.config.ts); `workers.dev` is disabled). The address is set once, in [`shared/admin-origin.ts`](shared/admin-origin.ts).

The admin used to live at `https://anime-ep-checker.dev`, which now only redirects ([ADR 0005](docs/adr/0005-admin-lives-at-anime-njil-dev.md)), so links in older Discord alerts still work. The redirect isn't in this repo. It's set by hand in the Cloudflare dashboard on the anime-ep-checker.dev zone:

- **DNS:** a proxied record so requests reach Cloudflare, e.g. `AAAA @ 100::` (proxied).
- **Rules → Redirect Rules:** match all incoming requests; dynamic target `concat("https://anime.njil.dev", http.request.uri.path)`; status 301; preserve query string.

**GitHub Actions (deploy):** set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as repository secrets. Pushes to `main` deploy automatically via [`.github/workflows/deploy-admin.yml`](.github/workflows/deploy-admin.yml).

Do **not** connect this repo in the Cloudflare dashboard (Workers Builds). That integration runs `wrangler deploy` from the repo root without a vinext build and will fail. Deploys are GitHub Actions only.

**Worker secrets (runtime):** after the first successful deploy, from the `admin/` directory set each variable from [`admin/.env.example`](admin/.env.example):

```bash
cd admin
pnpm dlx wrangler secret put ADMIN_PASSWORD --name anime-ep-checker-admin
pnpm dlx wrangler secret put ADMIN_SESSION_SECRET --name anime-ep-checker-admin
pnpm dlx wrangler secret put GITHUB_TOKEN --name anime-ep-checker-admin
# …repeat for every key in .env.example
```

Use `pnpm dlx`, not `npx`: the repo only allows pnpm, so npm refuses to run. If pnpm asks which packages to build, press Enter with none selected.

| Variable               | Description                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `ADMIN_PASSWORD`       | Password for the admin UI                                                                              |
| `ADMIN_SESSION_SECRET` | Random string (e.g. `openssl rand -hex 32`) that signs the login cookie; changing it logs everyone out |
| `GITHUB_TOKEN`         | Fine-grained PAT on this repo with **Contents: Write** and **Actions: Write** (to start checks)        |
| `GITHUB_REPO`          | `your-username/anime-ep-checker`                                                                       |
| `GITHUB_BRANCH`        | `main` (optional)                                                                                      |
| `MAL_CLIENT_ID`        | MAL API client ID                                                                                      |
| `MAL_CLIENT_SECRET`    | MAL API client secret                                                                                  |
| `MAL_REDIRECT_URI`     | `https://anime.njil.dev/api/mal/callback`                                                              |
| `MAL_REFRESH_TOKEN`    | From one-time OAuth at `/mal`                                                                          |
| `VAPID_PUBLIC_KEY`     | App badge push key pair, public half (see [App badge](#app-badge))                                     |
| `VAPID_PRIVATE_KEY`    | App badge push key pair, private half                                                                  |
| `PUSH_TRIGGER_SECRET`  | Random string (e.g. `openssl rand -hex 32`); the checker sends it to trigger drop pushes               |

**After the first deploy:**

1. Note your admin URL: `https://anime.njil.dev`
2. Update the MAL API client redirect URI and `MAL_REDIRECT_URI` to `…/api/mal/callback`
3. Shut down the old Vercel project if you migrated from it

**Local dev:** `cd admin && pnpm install && pnpm dev` (vinext on port 3001). Secrets come from `admin/.env` (or `admin/.env.local`); they are loaded for every name declared with `bindings.secret()` in [`admin/cloudflare.config.ts`](admin/cloudflare.config.ts). Auth uses `proxy.ts` the same as on Workers.

### 4. MyAnimeList

1. Create an API client at [myanimelist.net/apiconfig](https://myanimelist.net/apiconfig)
2. Set redirect URI to your admin callback URL
3. Open **/mal** on your deployed admin and connect your account
4. Copy the refresh token into Worker secrets as `MAL_REFRESH_TOKEN` (`pnpm dlx wrangler secret put MAL_REFRESH_TOKEN --name anime-ep-checker-admin`)

**Finding a MAL anime ID:** open the anime on MyAnimeList and copy the number from the URL:

`https://myanimelist.net/anime/55888/...` → `55888`

On the **Watching** page, you can usually leave this blank: the admin searches MAL by title and links the ID when the match is confident. Titles are then kept in sync with MAL.

### 5. Netflix cookie

For Netflix-tracked shows, copy your browser cookie string while logged into Netflix (DevTools → Network → any `netflix.com` request → `Cookie` header) into the `NETFLIX_COOKIE` GitHub secret. Refresh it if pathEvaluator requests start failing (expired session). When the cookie is missing or expired, the checker posts a one-time **Netflix cookie needs refresh** alert to your episode Discord channel via the bot (`DISCORD_BOT_TOKEN` + `DISCORD_CHANNEL_ID`).

### 6. Disney+

Disney+ checks try **anonymous content-edge metadata first** (no secret). For entity-UUID titles like Bleach, set `DISNEY_REFRESH_TOKEN`:

1. Open [disneyplus.com](https://www.disneyplus.com) while logged in (home or a show page — not `login.disney.com`).
2. DevTools → **Console** (main page context, not an iframe) and run:

```js
copy(
  JSON.parse(
    localStorage.getItem('__bam_sdk_access--disney-svod-3d9324fc_prod')
  ).context.refreshToken
)
```

That copies the BAM SDK refresh token to your clipboard. Paste it into the `DISNEY_REFRESH_TOKEN` GitHub secret.

**Fallback:** if the BAM key is missing, try:

```js
copy(
  JSON.parse(localStorage.getItem('DTCI-DISNEYPLUS.WEB-PROD.token'))
    .refresh_token
)
```

Do **not** use `context.token` / `access_token` — those are short-lived JWTs (~4h). The refresh value is a longer encrypted token (`typ: rt+jwt`).

Disney **rotates** the refresh token on every exchange. The checker saves the new value and, when `GH_SECRETS_TOKEN` is set, updates the `DISNEY_REFRESH_TOKEN` secret automatically after each run. You only need to re-copy the token manually if Disney revokes the session (logout, password change) or if `GH_SECRETS_TOKEN` is missing.

**`GH_SECRETS_TOKEN` setup:** create a fine-grained GitHub PAT on this repo with **Secrets: Read and write** and **Metadata: Read**. Add it as the `GH_SECRETS_TOKEN` Actions secret. Without it, rotation still works locally (`disney_refresh_token.txt` in `.gitignore`) but the secret in GitHub Actions will not self-update.

**AniList fallback:** when Disney auth fails or returns no episodes, Disney-tracked shows with a `malId` fall back to [AniList](https://anilist.co) airing schedules (no API key). Alerts still respect your `shows.json` drop time — the fallback never fires before the scheduled Disney+ window. Episode timing in alerts shows as **unknown** (AniList reports JP broadcast, which can be ~1h before the US Disney+ drop).

**GitHub Actions geo-block:** Disney often rejects refresh-token exchange from datacenter IPs (`forbidden-location` on hosted runners). In that case the checker uses the AniList fallback when possible and sends a one-time **Disney+ checks need attention** alert; Crunchyroll and Netflix continue. To verify Disney API data directly, run `pnpm episodes` (or `pnpm episodes -- --force`) from home with the env vars in `.env`.

Optional: set `DISNEY_REGION` (default `US`) if your account is in another region.

r/anime discussion links resolve to the AutoLovepon thread permalink when available (via Reddit search RSS), otherwise fall back to an r/anime search URL. No Reddit API secrets required.

### Reddit user post alerts

The checker polls selected Reddit accounts, and sites' RSS feeds, and posts to the same Discord channel as episode alerts (`DISCORD_CHANNEL_ID` or webhook). Reddit accounts are read via the **OAuth API** (`oauth.reddit.com`) when `REDDIT_CLIENT_ID` and `REDDIT_CLIENT_SECRET` are set, otherwise via logged-out RSS, which Reddit often blocks from GitHub Actions. Reddit no longer issues API keys without approval, so prefer a site's own RSS feed when it publishes the same posts.

1. Open [reddit.com/prefs/apps](https://www.reddit.com/prefs/apps) → **create another app** → type **script** (name e.g. `anime-ep-checker`; redirect URI can be `http://localhost`).
2. Copy the string under the app name → `REDDIT_CLIENT_ID`; copy **secret** → `REDDIT_CLIENT_SECRET`.
3. Add both as GitHub Actions secrets (gate + check jobs).

| Account                                                 | Filter                                               |
| ------------------------------------------------------- | ---------------------------------------------------- |
| [Anime Corner](https://animecorner.me/feed/) (site RSS) | Titles containing `Rankings` (weekly anime rankings) |

To avoid Reddit rate limits, the Actions gate (`src/should-run.ts`) only polls a feed during its posting window — the account's usual posting day plus the following day as a grace period (Eastern time: Fridays for Anime Corner) — every 15 minutes, and stops for the rest of the window once a post published in it has been seen (`lastPostPublishedAt`). Posts made outside the window are picked up at the next window. The full check reads feeds by the same rule (`src/jobs.ts`), or reads every feed on `--force`. A full check runs when a feed has no baseline in `state.json`, when a new matching post appears, or when fetches keep failing and the last successful check is stale (6+ hours, the same limit as the warning below). The first successful check **baselines** current posts without alerting; only newer posts notify afterward. If a feed cannot be fetched for 6+ hours after the last success (or after its window opened, whichever is later), the checker posts a one-time **Reddit user feed check failing** warning. Seen post IDs are stored under `state.meta.redditUserFeeds`.

A site's ranking post alert shows its **ranking chart** as the embed image: the checker reads the article and takes its first content image (`findRankingChartUrl` in `src/site-feed.ts`). If the chart can't be found, the alert goes out without it. A **Reddit discussion** button opens an r/anime search for the source and season (e.g. `Anime Corner Fall 2026`, newest first), so you can reach the thread without the checker reading Reddit.

u/Abysswatcherbel's karma ranking used to be watched here too. It was retired because their charts are only on Reddit, which blocks logged-out reads; the **karma ranking** alert below replaces it.

### Karma ranking alerts

Every **Sunday evening (Eastern)** the checker posts the week's **karma ranking**: the r/anime Top 10 episode discussions by karma, as a text list. Each row gives the rank, show and episode, karma and comment count, and links to that episode's r/anime discussion thread. The data comes from [AnimeKarmaList](https://animekarmalist.com/)'s public API (`/api/episodes?start=…&end=…&offset=0`, ISO 8601 dates; `offset` is a page index of 15 episodes sorted by karma, so the first page holds the Top 10). Karma is live, read when the alert goes out, not u/Abysswatcherbel's fixed 48-hour snapshot. An **Abysswatcherbel's ranking** button opens an r/anime search for u/Abysswatcherbel's posts (newest first), so you can look up their ranking chart yourself. The checker never fetches Reddit.

- **Week covered:** Monday 00:00 to the following Monday 00:00 Eastern, i.e. the week ending the Sunday it's sent. Sunday's threads have had only hours to collect karma, so they rank lower than they will end up.
- **When:** due from Sunday **20:00 Eastern** through the end of Monday (a grace day). The gate runs a full check every 30 minutes in that window until the week is sent; a failed or empty fetch is retried at the next one. Once sent, the week is recorded under `state.meta.karmaRanking` (`weekEnding`, `sentAt`) and not sent again.
- **Webhook fallback:** without the bot, the ranking goes out as the same embed with the search link at the end of the list (webhooks can't send buttons).

### Discord episode alerts (`#anime-alerts`)

Episode alerts use a **classic embed** with a MAL cover thumbnail, plus a top-level message line (e.g. **Yani Neko — Episode 4 is out**) so mobile notifications show readable text. Metadata (season, score, countdown, timing) lives in the embed; Watch / r/anime / MAL are link buttons below. Requires `DISCORD_BOT_TOKEN` + `DISCORD_CHANNEL_ID`; webhook fallback sends a simplified embed with markdown links.

### Discord watching dashboard

The bot maintains a **pinned message per tracked show** in `#watching` using a **classic embed** (MAL cover thumbnail, status, progress, score, next episode, countdown, expected drop) plus a top-level **notification line** (e.g. **One Piece** — MAL 1100 / ? · Next Episode 1160 · Upcoming) so mobile push previews show readable text. Each card also includes **Watch** and **r/anime** link buttons when available. Requires `DISCORD_BOT_TOKEN`, `DISCORD_WATCHING_CHANNEL_ID`, and **MAL secrets on GitHub Actions** (for dashboard sync). Update MAL progress from the admin CMS, not from Discord. If MAL is missing from Actions, the dashboard shows **MAL not configured**; if auth fails, it shows **MAL unavailable**.

### MAL score alerts

On each checker run, the bot compares each show’s MAL **mean score** to the last stored value in `state.json`. A change of **0.05 or more** posts a **score pickup** (green) or **score drop** (red) embed to `#anime-alerts` with cover art and old → new score. Smaller moves are ignored. First fetch baselines the score without alerting.

### App badge

When the admin is added to an iPhone Home Screen (iOS 18.4+), its icon can show how many Watching shows are behind on MAL. Turn it on from the account menu ("Turn on app badge"); "Send test badge push" checks the whole path. Each drop sends a push (title, episode, new count) alongside the Discord alert; the count also refreshes whenever the app opens. Design: [ADR 0003](docs/adr/0003-admin-worker-sends-web-push.md).

Setup, once:

1. Generate a VAPID key pair and set both halves as Worker secrets:

   ```bash
   node -e "const s=crypto.subtle;s.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(async k=>{console.log('VAPID_PUBLIC_KEY='+Buffer.from(await s.exportKey('raw',k.publicKey)).toString('base64url'));console.log('VAPID_PRIVATE_KEY='+(await s.exportKey('jwk',k.privateKey)).d)})"
   ```

2. Set the same random `PUSH_TRIGGER_SECRET` as a Worker secret and a GitHub Actions secret.
3. Subscriptions live in the `PUSH_SUBSCRIPTIONS` KV namespace declared in [`admin/cloudflare.config.ts`](admin/cloudflare.config.ts).

### Plan-to-watch airing alerts

Once per day (or whenever a tracked show is in its drop window), the checker fetches your MAL **plan to watch** list and sends a **one-shot** Discord alert for each title that is either **currently airing** or **starts within the next 7 days**. Alerted MAL IDs are stored in `state.json` so you only get pinged once per title; removing a show from plan-to-watch and re-adding it later can alert again. The full PTW list is also saved to `state.meta.planToWatch` for the admin **/ptw** page. Requires the same MAL OAuth secrets as the watching dashboard.

### Related anime alerts

MAL is supposed to notify you when new related entries (sequels, spin-offs, etc.) are added to anime on your list, but it doesn't reliably. Once a week on **Sunday (Eastern)**, the checker fetches your MAL **completed** list (the admin **Watched** page), looks up each title's `related_anime` (about 1 request per second to respect MAL's undocumented rate limits), and posts a Discord alert for any related entry that wasn't there the previous week. Related titles already on your MAL list, and `character` / `other` relations, are skipped. The first check for each title baselines it without alerting. Seen IDs are stored in `state.meta.relatedAnimeSeen`. If MAL responds with **429** or **403** (rate limited), the run stops immediately, posts a Discord notice, and leaves unchecked titles for next Sunday. This pass ignores forced runs, so editing shows in the admin doesn't trigger extra MAL calls.

### Platforms

The checker finds which **platforms** carry each show on your four lists in Canada, for the admin to show ([ADR 0006](docs/adr/0006-platforms-from-tmdb-and-anilist.md)):

- **When:** once a day for shows it hasn't looked up yet; every show is looked up again weekly.
- **Sources:** TMDB (JustWatch data) says which subscriptions include the show in Canada, for its season when TMDB has one, else the whole series. [Fribb/anime-lists](https://github.com/Fribb/anime-lists) matches MAL IDs to TMDB, and AniList has the links. A show the list can't match uses AniList's platforms.
- **Platforms:** Crunchyroll, Netflix, Disney+, Prime Video and HIDIVE. Amazon add-on channels count as the service itself; renting, buying and free-with-ads don't count.
- **Saved to:** `platforms.json`, committed with `state.json`. A lookup that fails keeps the last known platforms and is tried again the next day.
- **Setup:** needs the `TMDB_READ_TOKEN` secret; without it the check is skipped.

### Google Calendar sync

The checker mirrors upcoming drops to a Google Calendar (your **Anime Drops** calendar):

- **Finite seasons:** events for every remaining episode through the season end
- **Ongoing:** only the next upcoming episode (recreated after each drop)
- **30 minutes** long, with popup reminders **10 minutes before** and **at start**
- Title includes episode name when Crunchyroll already lists that episode in the season catalog

**One-time setup:**

1. Google Cloud Console → enable **Google Calendar API**
2. Create a **service account** → Keys → add JSON key
3. Copy `client_email` from the JSON
4. Google Calendar → Anime Drops → **Share with specific people** → add that email with **Make changes to events**
5. Calendar settings → **Integrate calendar** → copy **Calendar ID**
6. Add GitHub secrets `GOOGLE_SERVICE_ACCOUNT_JSON` (full JSON) and `GOOGLE_CALENDAR_ID`

When an episode drops, its calendar event is removed. Use **Add break** in the admin (below) when a show pauses: later drops shift and Discord + Calendar events rebuild.

## Everyday commands

Node comes from `.node-version` and pnpm from `devEngines` in `package.json` (downloaded on first use). [vite-plus](https://viteplus.dev) (`vp`) runs formatting, lint and tests. The root and `admin/` are one pnpm workspace: `pnpm install` at the root installs both and sets up the pre-commit hook (`vp staged`, which fixes formatting and lint in staged files).

| Command                      | Does                                                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `pnpm dev`                   | the admin's dev server (`admin/`, port 3001)                                                                             |
| `pnpm build`                 | the admin's production build                                                                                             |
| `pnpm check`                 | format check for the whole repo, then lint and types for the checker and the admin; changes nothing and talks to nothing |
| `pnpm format`                | fixes formatting                                                                                                         |
| `pnpm test`                  | the checker's and the admin's unit tests, once                                                                           |
| `node src/should-run.ts`     | the cron gate only (Actions runs it from a sparse checkout, no install)                                                  |
| `pnpm episodes -- --dry-run` | the real checker in dry-run mode: it still calls the live providers but skips the alerts                                 |
| `pnpm episodes -- --force`   | the real checker, ignoring drop windows (debug)                                                                          |

`pnpm check` and `pnpm test` are safe anywhere. **`pnpm episodes` is the live checker:** without `--dry-run` it sends real Discord alerts and writes `state.json`. Actions runs it as `node --run episodes` with no install (ADR 0002).

Local secrets live in `.env` (root checker, see [`.env.example`](.env.example)) and `admin/.env` (admin, see [`admin/.env.example`](admin/.env.example)). `pnpm episodes` loads the root `.env` if present; vinext loads `admin/.env`. Both can be plain files or [1Password Environment](https://developer.1password.com/docs/environments/) local `.env` mounts. With mounts, the 1Password app must be running and unlocked for `.env` to be readable.

## CI, deploys and releases

- **CI:** [`.github/workflows/ci.yml`](.github/workflows/ci.yml) calls [n9d0g/baseline](https://github.com/n9d0g/baseline)'s shared workflow on every pull request to `main` (not when only `state.json` changes): `pnpm check`, `pnpm test`, then it records the tested code.
- **Deploys:** every push to `main` except data-only commits (`state.json`, `shows.json`, `platforms.json`) runs [`.github/workflows/deploy-admin.yml`](.github/workflows/deploy-admin.yml), one at a time and never cancelled: check and test (skipped when the PR's CI already tested the same code), version, build, `vinext-cloudflare deploy`, release, and a Discord message to `DISCORD_DEPLOY_WEBHOOK_URL`. The steps other than the build and the deploy are n9d0g/baseline's shared actions.
- **The checker** has its own workflow, [`.github/workflows/check-episodes.yml`](.github/workflows/check-episodes.yml), dispatched by the external cron ([Reliable polling](#reliable-polling)).

### Releases

Releases happen in the deploy, with nothing to merge (ADR 0004):

- **The version** is the last `v*` tag, bumped as the merged PR's title asks (n9d0g/baseline's `version` action): `feat` → minor; `fix`, `perf`, `refactor`, `build` → patch; `!` → minor while below 1.0. Other types (`chore`, `ci`, `docs`, `style`, `test`) deploy without a new version.
- **Once the deploy succeeds**, it creates the GitHub Release `vX.Y.Z` on the deployed commit (the PR title is its note), then pushes `chore: release X.Y.Z` to `main` to bump `admin/package.json`. That push doesn't start another deploy.
- **In the admin**, the account menu shows the version and links to **Release notes** (`/releases`), built from the GitHub Releases. An open tab that's out of date shows a toast offering to update.
- **Merging:** PRs are squash-merged only, so **PR titles must be conventional commits with a gitmoji shortcode** (`feat: :sparkles: …`, `fix: :bug: …`, `chore: :wrench: …`).

## CMS usage

1. Open your Cloudflare admin URL and sign in
2. Switch lists with the tabs: **Watching** (`/`), **On hold**, **Plan to watch** (`/ptw`) and **Watched** — along the bottom on a phone, in the header on a wider screen
3. On **Watching**, tap a show to open its sheet (**Watch**, **Schedule**, **Setup**, **Manage**), or **+** to add one; in **Setup**, choose **Crunchyroll**, **Netflix**, or **Disney+** and paste the series/title URL
4. **MAL anime ID** is optional: if left blank, the admin tries to auto-match from the show title on load; once linked, the ID is hidden behind **Edit** in **Setup** (still editable)
5. Watching show **titles** sync from MAL when a `malId` is known (on page load via `POST /api/shows/sync-mal`)
6. Choose **Finite season** or **Ongoing**
7. Set start date/time (**Japan Time / JST**), start episode number, and premiere batch size
8. **Save** in **Setup** commits that one show to `shows.json` on GitHub (one Save, one commit); closing the sheet with unsaved edits asks to discard them
9. **Add break** (saved shows only, in **Schedule**) adds a 1-week break after the last dropped episode (`schedule.breaks`), so later drops shift by 7 days and earlier ones stay; it clears Calendar event state so the checker rebuilds Discord/Calendar events on the next forced run. Existing breaks are listed with **Remove**, which saves straight away

The admin `GITHUB_TOKEN` PAT needs **Actions: Write** so that **Add break** and every move between lists can start a check straight away. Without it, a move waits for the next scheduled check (the toast says so); for **Add break**, run **Actions → Check anime episodes → Run workflow** with **force** after adding a break.

### Plan to watch page (`/ptw`)

Shows your MAL plan-to-watch list from `state.meta.planToWatch`, grouped into **Airing**, **Not yet aired**, and **Aired**. Use **Refresh** to fetch the latest list from MAL and save a new snapshot to `state.json`. The checker also refreshes this snapshot during its plan-to-watch alert pass.

When you move a show to Watching, the form preselects Crunchyroll, Netflix or Disney+ (in that order) when the show is known to be there, and fills in the URL when it names the title. Old-style Crunchyroll links (`crunchyroll.com/naruto`) don't, so that URL is left for you to paste.

### Platforms in the admin

Rows on every list end with the logos of the show's [platforms](#platforms) in Canada, and its sheet has a button for each. On Watching and On hold, the provider comes first with your saved URL. A platform with no direct link opens TMDB's page of where to watch the show. Plan to watch can be filtered to one platform. `GET /api/platforms` reads them from `platforms.json`.

### Link previews and icons

Pasting the admin's address into Notion, Slack or Discord shows a card with the title, the description and `admin/public/icons/og.png`. These come from the generic Open Graph and Twitter tags in [`admin/app/layout.tsx`](admin/app/layout.tsx), always on `https://anime.njil.dev` (`shared/admin-origin.ts`). The card names no shows and shows no progress: nothing behind the password gets out, and every page stays `noindex`.

Signed out, `/` serves the login page in place with a 200 instead of redirecting to `/login`, because Notion's previewer shows a blank link for a redirect to a login page. Other pages still redirect, and the API still answers 401. After sign-in the login page reloads `/` in full.

The art in `admin/public/icons/icon-512.png` (also `icon-180.png` and `icon-192.png`) is the source for the other icons. After changing it, run `pnpm --filter ./admin icons` to write the card (`icons/og.png`, 1200×630, no text) and `admin/public/favicon.ico`, then commit both.

## Files

| File                                                                           | Purpose                                                                                                       |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| [`shows.json`](shows.json)                                                     | Tracked series + weekly schedules                                                                             |
| [`state.json`](state.json)                                                     | Last notified episode per show                                                                                |
| [`platforms.json`](platforms.json)                                             | Each show's platforms in Canada                                                                               |
| [`src/check.ts`](src/check.ts)                                                 | Main checker CLI                                                                                              |
| [`shared/schedule.ts`](shared/schedule.ts)                                     | Expected drop times + drop windows                                                                            |
| [`shared/`](shared/)                                                           | Pure modules imported by both the checker and the admin (types, provider URLs, watch URLs, Reddit search URL) |
| [`src/crunchyroll.ts`](src/crunchyroll.ts)                                     | Crunchyroll API client                                                                                        |
| [`src/netflix.ts`](src/netflix.ts)                                             | Netflix pathEvaluator client (cookie auth)                                                                    |
| [`src/disney.ts`](src/disney.ts)                                               | Disney+ explore API client (refresh token auth)                                                               |
| [`src/anilist.ts`](src/anilist.ts)                                             | AniList airing schedules: Disney+ fallback + per-episode broadcast times for breaks                           |
| [`src/airing-schedule.ts`](src/airing-schedule.ts)                             | Refreshes each show's saved AniList airing schedule                                                           |
| [`src/reddit.ts`](src/reddit.ts)                                               | r/anime discussion lookup (AutoLovepon RSS + search fallback)                                                 |
| [`src/reddit-feeds.ts`](src/reddit-feeds.ts)                                   | Reddit user submission feeds + Discord alerts                                                                 |
| [`src/discord.ts`](src/discord.ts)                                             | Discord bot/webhook alerts + score alerts                                                                     |
| [`src/discord-format.ts`](src/discord-format.ts)                               | Embed formatting helpers                                                                                      |
| [`src/discord-dashboard.ts`](src/discord-dashboard.ts)                         | #watching dashboard sync                                                                                      |
| [`src/google-calendar.ts`](src/google-calendar.ts)                             | Google Calendar episode sync                                                                                  |
| [`src/dashboard.ts`](src/dashboard.ts)                                         | Dashboard status + embed builder                                                                              |
| [`src/mal.ts`](src/mal.ts)                                                     | MAL read-only progress (checker)                                                                              |
| [`src/mal-score.ts`](src/mal-score.ts)                                         | MAL score spike/tank detection                                                                                |
| [`src/plan-to-watch.ts`](src/plan-to-watch.ts)                                 | MAL plan-to-watch airing alerts                                                                               |
| [`src/related-anime.ts`](src/related-anime.ts)                                 | Weekly MAL related anime (sequel etc.) alerts                                                                 |
| [`src/karma-ranking.ts`](src/karma-ranking.ts)                                 | Weekly r/anime karma ranking alert (AnimeKarmaList)                                                           |
| [`src/platforms.ts`](src/platforms.ts)                                         | Daily lookup of each show's platforms in Canada (TMDB + AniList)                                              |
| [`src/jobs.ts`](src/jobs.ts)                                                   | The checker's jobs: one due rule each, shared by the gate and the check                                       |
| [`src/should-run.ts`](src/should-run.ts)                                       | Cheap gate for Actions (sparse checkout, no package install)                                                  |
| [`admin/`](admin/)                                                             | Cloudflare CMS (vinext)                                                                                       |
| [`.github/workflows/check-episodes.yml`](.github/workflows/check-episodes.yml) | Gate + full episode check (`schedule`, `workflow_dispatch`, or external cron)                                 |
| [`.github/workflows/deploy-admin.yml`](.github/workflows/deploy-admin.yml)     | Deploy admin Worker, release the version, Discord deploy notify                                               |

## Notes

- Crunchyroll uses an undocumented internal API (anonymous token). Netflix uses an unofficial Shakti endpoint with your session cookie. Disney+ uses private bamgrid explore APIs with your session cookie. All may break if endpoints change.
- Episode availability uses premium/simulcast timing on CR, Shakti availability on Netflix, and release metadata on Disney+.
- Schedule times are stored in UTC, entered as **JST** in the CMS, and shown as **Eastern** in Discord.
- Requires **Node 26.13.1** (local and GitHub Actions).
- `vite-plus` and the `vite` alias to its core are pinned together in the `pnpm-workspace.yaml` catalog; Renovate moves them as one group. Formatting output can change between versions, so run `pnpm format` after a bump.
- Exact-pinned admin dev dependencies (no `^`), on purpose: `@cloudflare/vite-plugin` and `cf` are prereleases; a caret range doesn't float sensibly between beta tags, so bump them by hand.
- pnpm 12 keeps its default `minimumReleaseAge` of one day: a dependency version published in the last 24 hours fails install (`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`). Wait it out rather than relaxing the policy.
