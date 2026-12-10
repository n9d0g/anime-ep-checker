# Monthly check: anime-ep-checker

The repo-specific part of the monthly check. Read it alongside the shared checklist, which already covers Renovate PRs, runtime pins, free-plan headroom, secret expiry, docs drift, knip, stale branches and triage.

Renovate here: `github>n9d0g/baseline` (which carries the one-day `minimumReleaseAge` pnpm 12 needs), plus `rebaseWhen: conflicted` (the checker pushes `state.json` every few minutes, and Renovate never touches it), one group for vite-plus and its core, and its own PR for `@cloudflare/vite-plugin` and `cf`.

## Extra checks

1. **The checker is still running.** The external cron (cron-job.org) dispatches Check anime episodes every 5 minutes.

   ```sh
   gh run list --workflow check-episodes.yml --limit 10
   gh run list --workflow check-episodes.yml --status failure --limit 20
   ```

   The newest run should be minutes old. If none in the last hour, the cron job or its fine-grained PAT has stopped: report it. Failures at "Getting action download info" or "Service Unavailable" are GitHub outages (README "Reliable polling"); repeated failures in the **check** job are not.

2. **State is still being committed.**

   ```sh
   git fetch origin && git log origin/main -3 --format='%ci %s' -- state.json
   ```

   Expect a commit since the last drop of any show on Watching. A gap with green runs means the "Commit state updates" step is skipping or failing.

3. **Provider and API warnings in recent full checks.** Gate-only ticks finish in about 15 seconds; runs over 40 seconds ran the **check** job. Scan the newest few:

   ```sh
   gh run list --workflow check-episodes.yml --limit 500 --json databaseId,startedAt,updatedAt,conclusion \
     -q '[.[] | select((.updatedAt|fromdate) - (.startedAt|fromdate) > 40)] | .[:5][] | "\(.databaseId) \(.startedAt) \(.conclusion)"'
   gh run view <id> --log | awk -F'\t' '$1 == "check"' | grep -iwE 'error|failed|forbidden|401|403|429|needs refresh|needs attention'
   ```

   An occasional Reddit RSS 404 or 429 is normal; the same error in every run is not.

   Crunchyroll, Netflix (Shakti) and Disney+ (bamgrid) are unofficial APIs; AniList, MyAnimeList, Reddit, Anime News Network, Anime Corner, Google Calendar and Discord are also called. Report any that error every time. "Netflix cookie needs refresh" and "Disney+ checks need attention" mean the owner must re-copy `NETFLIX_COOKIE` or `DISNEY_REFRESH_TOKEN` (README §5 and §6); Disney's `forbidden-location` on hosted runners is expected.

4. **Shows on Watching whose last episode has dropped.** Compare each finite show's `episodeCount` with `lastEpisodeNumber` in `state.json` (minus `episodeOffset` when the provider numbers across seasons):

   ```sh
   node -e 'const s=require("./shows.json").shows,t=require("./state.json").shows;for(const x of s){const st=t[x.id]||{};console.log(x.id,x.schedule.mode,"count",x.schedule.episodeCount??"-","last",st.lastEpisodeNumber??"-","offset",st.episodeOffset??0)}'
   ```

   List the ones that are done so the owner can move them off Watching in the admin.

5. **The admin is deployed and up.**

   ```sh
   gh run list --workflow deploy-admin.yml --limit 5
   curl -sS -o /dev/null -w '%{http_code}\n' https://anime.njil.dev/
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' 'https://anime-ep-checker.dev/on-hold?x=1'
   ```

   The last deploy should be green and the site should answer (200, or a redirect to sign-in). The old domain should answer `301 https://anime.njil.dev/on-hold?x=1`, keeping old Discord links working (ADR 0005); if it doesn't, check the redirect rule in the README. Check that the newest `v*` tag matches `admin/package.json`'s version: `git describe --tags --abbrev=0 origin/main` vs `jq -r .version admin/package.json`.

6. **Secrets only this repo has** (the shared checklist covers expiry in general): `GH_SECRETS_TOKEN` (fine-grained PAT, Disney token rotation), the cron-job.org PAT (Actions: Write), the admin Worker's `GITHUB_TOKEN` PAT, and `MAL_REFRESH_TOKEN`. Report any that expire within 45 days if their expiry is visible; you can't read their values.

7. **Exact pins.** vite-plus and its `vite` alias stay pinned together in the `pnpm-workspace.yaml` catalog, and the admin's `@cloudflare/vite-plugin` and `cf` (prereleases) stay exact, with no `^` (README Notes). After merging their PRs, run `pnpm check`, `pnpm test` and `pnpm build` at the root.

## Fixes the run may make itself

- Push fixes onto a Renovate branch when an update breaks typecheck, lint, tests or the admin build (code changes for a new API, `pnpm format` after a vite-plus bump), then merge once CI is green.
- Re-run a check-episodes run that failed on a GitHub outage: `gh run rerun <id> --failed`.
- Bump `.node-version` to a newer exact patch of the same major (the only place Node is pinned; CLAUDE.md "Node").
- Fix docs that drifted from the code (README, GLOSSARY, ADRs) in a `docs:` PR.

## Leave alone

- `state.json`: never edit or commit it. The checker and the admin own it (ADR 0001).
- `shows.json`: admin data. Report shows to move off Watching; don't remove them.
- Don't run `pnpm episodes` locally or `gh workflow run check-episodes.yml`: both send real Discord alerts and push state.
- Secrets and tokens (`NETFLIX_COOKIE`, `DISNEY_REFRESH_TOKEN`, PATs, the cron-job.org job): report, don't rotate.
- Version tags and `admin/package.json`'s version: the deploy sets them (ADR 0004).
- pnpm's one-day `minimumReleaseAge`: wait out a too-new version rather than relaxing it.
- A Node major (`.node-version`) or a beta-to-stable jump for `@cloudflare/vite-plugin` / `cf`: review it, but if it needs more than a small fix, leave the PR open and report it.
