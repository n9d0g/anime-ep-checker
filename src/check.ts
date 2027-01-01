import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { refreshAiringSchedule } from './airing-schedule.ts'
import { createAlerts, type Alerts } from './alerts.ts'
import { JOBS, runJobs, type Job } from './jobs.ts'
import {
  clearGoogleCalendarEventForEpisode,
  getGoogleCalendarConfigFromEnv,
  type GoogleCalendarConfig,
} from './google-calendar.ts'
import { fetchMalAnimeDetails } from './mal.ts'
import {
  getAppBadgePushConfigFromEnv,
  notifyAppBadgeDrop,
  type AppBadgePushConfig,
  type DropNotice,
} from './app-badge-push.ts'
import {
  createProviderAdapters,
  createProviderLookup,
  type ProviderAdapters,
} from './provider-lookup.ts'
import { findAnimeDiscussionUrl } from './reddit.ts'
import {
  decideShow,
  planShowLookup,
  type LookupPlan,
  type ShowAlert,
  type ShowDecision,
} from './show-decision.ts'
import { writeStateCommitMessage } from './state-commit.ts'
import { normalizeShowProvider, providerLabel } from '../shared/shows.ts'
import type { EpisodeSnapshot } from './types.ts'
import type { PlatformsFile } from '../shared/platforms.ts'
import type { Show, ShowState, ShowsFile, StateFile } from '../shared/types.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SHOWS_PATH = resolve(ROOT, 'shows.json')
const STATE_PATH = resolve(ROOT, 'state.json')
const PLATFORMS_PATH = resolve(ROOT, 'platforms.json')

async function readJson<T>(path: string, fallback?: T): Promise<T> {
  try {
    const raw = await readFile(path, 'utf8')
    return JSON.parse(raw) as T
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT' &&
      fallback !== undefined
    ) {
      return fallback
    }
    throw error
  }
}

async function writeJson(path: string, data: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

/** The App badge push config and the drops alerted so far this run. */
interface AppBadgeRun {
  config: AppBadgePushConfig
  drops: DropNotice[]
}

export interface CheckOptions {
  showsPath?: string
  statePath?: string
  platformsPath?: string
  /** Where alerts go; defaults to Discord, or the logger on a dry run. */
  alerts?: Alerts
  calendar?: GoogleCalendarConfig
  /** The streaming providers; defaults to the real ones, new for each run. */
  providers?: ProviderAdapters
  dryRun?: boolean
  force?: boolean
  /** Where to tell the admin about drops for the App badge push. */
  appBadge?: AppBadgePushConfig
  /** The jobs to run after the shows; defaults to all of them. */
  jobs?: Job[]
}

/** Sends the alert the decision asked for. */
async function sendShowAlert(
  alerts: Alerts,
  show: Show,
  alert: ShowAlert
): Promise<void> {
  if (alert.kind === 'still-waiting') {
    console.log(
      `  Episode ${alert.episodeNumber} is past its drop; sending still-waiting alert`
    )
    await alerts.send({ ...alert, show })
    return
  }

  const { episodeNumber } = alert
  console.log(`  Episode ${episodeNumber} is available`)
  console.log(`  Timing: ${alert.timingStatus}`)
  await alerts.send({
    kind: 'drop',
    show,
    latestSnapshot: alert.latestSnapshot,
    episodeNumber,
    timingStatus: alert.timingStatus,
    expectedDropAt: alert.expectedDropAt,
    actualDropAt: alert.actualDropAt,
    loadExtras: async () => {
      const discussionUrl = await findAnimeDiscussionUrl(
        show.title || show.id,
        episodeNumber,
        show.redditSearchTitle
      )
      console.log(`  Reddit discussion: ${discussionUrl}`)

      let malDetails = null
      if (show.malId) {
        const malResult = await fetchMalAnimeDetails(show.malId)
        if (malResult.status === 'ok') {
          malDetails = malResult.details
        }
      }
      return { discussionUrl, malDetails }
    },
  })
}

/**
 * After a drop is alerted and recorded: clear its Calendar event and tell the
 * admin for the App badge. Both leave the process, so a dry run skips them.
 */
async function afterDrop({
  calendarConfig,
  appBadge,
  show,
  alert,
  state,
  noteStateChange,
}: {
  calendarConfig: GoogleCalendarConfig
  appBadge: AppBadgeRun
  show: Show
  alert: Extract<ShowAlert, { kind: 'drop' }>
  state: StateFile
  noteStateChange: (reason: string) => void
}): Promise<void> {
  const showId = show.id
  const { episodeNumber } = alert
  // The alert is already out, so a Calendar failure must not fail the show
  // (that would skip saving state and re-send the alert next run).
  try {
    const calendarCleared = await clearGoogleCalendarEventForEpisode(
      calendarConfig,
      showId,
      episodeNumber,
      state
    )
    if (calendarCleared) {
      noteStateChange(
        `Google Calendar event cleared for ${show.title || showId} ep ${episodeNumber}`
      )
      console.log('  Google Calendar event cleared')
    }
  } catch (error) {
    console.warn(
      `  Google Calendar clear failed: ${
        error instanceof Error ? error.message : error
      }`
    )
  }

  const notice: DropNotice = {
    showId,
    showTitle: show.title || showId,
    episodeNumber,
    episodeTitle: alert.latestSnapshot.episode.title?.trim() || null,
    ...(show.season ? { season: show.season } : {}),
    ...(show.part ? { part: show.part } : {}),
  }
  const pushed = await notifyAppBadgeDrop(
    appBadge.config,
    notice,
    appBadge.drops
  )
  appBadge.drops.push(notice)
  if (pushed === 'sent') {
    console.log('  App badge push sent')
  }
}

function logSkippedLookup(plan: Exclude<LookupPlan, { kind: 'look_up' }>) {
  if (plan.kind === 'schedule_ended') {
    console.log('  No next drop: the schedule has no more episodes')
  } else if (plan.kind === 'no_expected_time') {
    console.log(`  Could not compute the next drop time for ep ${plan.episode}`)
  } else {
    console.log(
      `  Outside drop window for next drop ep ${plan.nextDrop.episode} (expected ${plan.nextDrop.expectedAt.toISOString()})`
    )
  }
}

function logDecision(decision: ShowDecision, show: Show): void {
  switch (decision.kind) {
    case 'previous_season_baseline':
      console.log('  Baseline: previous season only')
      return
    case 'previous_season_on_provider':
      console.log('  Next drop not out: provider still has the previous season')
      return
    case 'baseline': {
      const { episode } = decision.snapshot
      console.log(
        `  Baseline set to episode ${episode.episode} (${episode.id})`
      )
      return
    }
    case 'not_out_yet':
      console.log(
        `  Next drop ep ${decision.episodeNumber} not out yet (latest on ${providerLabel(show.provider)}: ${decision.snapshotEpisode})`
      )
      return
    default:
      return
  }
}

export async function checkShows({
  showsPath = SHOWS_PATH,
  statePath = STATE_PATH,
  platformsPath = PLATFORMS_PATH,
  calendar: calendarConfig = getGoogleCalendarConfigFromEnv(),
  providers = createProviderAdapters(),
  dryRun = false,
  alerts = createAlerts({ dryRun }),
  force = false,
  appBadge: appBadgeConfig = getAppBadgePushConfigFromEnv(),
  jobs = JOBS,
}: CheckOptions = {}): Promise<{
  stateChanged: boolean
  state: StateFile
  /** IDs of shows whose check threw; the rest of the run still completed. */
  failedShows: string[]
  /** The due jobs that ran. */
  ranJobs: string[]
}> {
  const showsFile = await readJson<ShowsFile>(showsPath, { shows: [] })
  const state = await readJson<StateFile>(statePath, { shows: {} })
  const platforms = await readJson<PlatformsFile>(platformsPath, { shows: {} })
  const platformsBefore = JSON.stringify(platforms)
  const shows = (showsFile.shows ?? []).map(normalizeShowProvider)
  const now = new Date()
  let stateChanged = false
  const stateChangeReasons: string[] = []
  const failedShows: string[] = []
  const appBadge: AppBadgeRun = { config: appBadgeConfig, drops: [] }

  const noteStateChange = (reason: string) => {
    stateChangeReasons.push(reason)
    stateChanged = true
  }

  const lookup = createProviderLookup({
    alerts,
    state,
    now,
    noteStateChange,
    providers,
  })

  for (const show of shows) {
    try {
      const showId = show.id
      const providerId = lookup.resolveId(show)
      const previousState: ShowState | null = state.shows[showId] ?? null

      console.log(
        `Checking ${show.title || showId} (${providerLabel(show.provider)} ${providerId})...`
      )

      // Before planning: the AniList schedule moves the drop window.
      const aniList = await refreshAiringSchedule({
        show,
        showState: previousState,
        now,
      })
      const { airingSchedule } = aniList

      const plan = planShowLookup({
        show,
        previousState,
        now,
        force,
        airingSchedule,
      })
      let snapshot = null
      if (plan.kind === 'look_up') {
        if (plan.mode) {
          console.log(
            plan.mode === 'drop_window' ? '  In drop window' : '  In late slot'
          )
        }
        snapshot = await lookup.lookUpEpisode(show, plan.nextDrop.expectedAt)
      } else {
        logSkippedLookup(plan)
      }

      const outcome = decideShow({
        show,
        previousState,
        aniList,
        plan,
        snapshot,
        now,
      })
      if (outcome.decision) {
        logDecision(outcome.decision, show)
      }

      // The alert goes out before the state records it, so a failed send
      // fails the show and is tried again next run.
      if (outcome.alert) {
        await sendShowAlert(alerts, show, outcome.alert)
      }
      if (outcome.state) {
        state.shows[showId] = outcome.state
      }
      for (const reason of outcome.reasons) {
        noteStateChange(reason)
      }
      if (outcome.alert?.kind === 'drop' && !dryRun) {
        await afterDrop({
          calendarConfig,
          appBadge,
          show,
          alert: outcome.alert,
          state,
          noteStateChange,
        })
      }
    } catch (error) {
      failedShows.push(show.id)
      console.error(
        `  Check failed for ${show.title || show.id}: ${
          error instanceof Error ? error.message : error
        }`
      )
    }
  }

  const jobResult = await runJobs(
    {
      shows,
      state,
      platforms,
      now,
      force,
      dryRun,
      alerts,
      calendar: calendarConfig,
    },
    jobs
  )
  if (jobResult.changed) {
    stateChangeReasons.push(...jobResult.reasons)
    stateChanged = true
  }

  if (JSON.stringify(platforms) !== platformsBefore && !dryRun) {
    await writeJson(platformsPath, platforms)
  }
  if (stateChanged && !dryRun) {
    await writeJson(statePath, state)
    writeStateCommitMessage(stateChangeReasons)
  }

  return { stateChanged, state, failedShows, ranJobs: jobResult.ran }
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isMain) {
  const dryRun = process.argv.includes('--dry-run')
  const force = process.argv.includes('--force')

  checkShows({ dryRun, force })
    .then(({ stateChanged, failedShows }) => {
      if (failedShows.length > 0) {
        console.error(`Checks failed for: ${failedShows.join(', ')}`)
        process.exitCode = 1
      }
      if (dryRun) {
        console.log(
          stateChanged
            ? 'Dry run complete (state would be updated).'
            : 'Dry run complete (no changes).'
        )
        return
      }
      console.log(stateChanged ? 'State updated.' : 'No state changes.')
    })
    .catch((error) => {
      console.error(error)
      process.exitCode = 1
    })
}
