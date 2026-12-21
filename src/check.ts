import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  refreshAiringSchedule,
  shouldSaveAiringSchedule,
} from './airing-schedule.ts'
import { getShowState, getTimingStatus } from './compare.ts'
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
  createProviderLookup,
  fetchLatestEpisode,
  resolveProviderId,
  type FetchEpisode,
} from './provider-lookup.ts'
import { findAnimeDiscussionUrl } from './reddit.ts'
import {
  decideShow,
  planShowLookup,
  type LookupPlan,
  type ShowDecision,
} from './show-decision.ts'
import { writeStateCommitMessage } from './state-commit.ts'
import { normalizeShowProvider, providerLabel } from '../shared/shows.ts'
import type { EpisodeSnapshot } from './types.ts'
import type { Show, ShowsFile, StateFile } from '../shared/types.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SHOWS_PATH = resolve(ROOT, 'shows.json')
const STATE_PATH = resolve(ROOT, 'state.json')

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
  /** Where alerts go; defaults to Discord, or the logger on a dry run. */
  alerts?: Alerts
  calendar?: GoogleCalendarConfig
  /** Provider lookup for Crunchyroll and Netflix shows. */
  fetchEpisode?: FetchEpisode
  dryRun?: boolean
  force?: boolean
  /** Where to tell the admin about drops for the App badge push. */
  appBadge?: AppBadgePushConfig
  /** The jobs to run after the shows; defaults to all of them. */
  jobs?: Job[]
}

async function announceEpisode({
  alerts,
  calendarConfig,
  dryRun,
  show,
  showId,
  latestSnapshot,
  episodeNumber,
  expectedDropAt,
  state,
  noteStateChange,
  appBadge,
}: {
  alerts: Alerts
  calendarConfig: GoogleCalendarConfig
  dryRun: boolean
  appBadge: AppBadgeRun
  show: Show
  showId: string
  latestSnapshot: EpisodeSnapshot
  episodeNumber: number
  expectedDropAt: string
  state: StateFile
  noteStateChange: (reason: string) => void
}): Promise<void> {
  const actualDropAt = latestSnapshot.episode.availableAt ?? null
  const timingStatus = getTimingStatus(expectedDropAt, actualDropAt)

  console.log(`  Episode ${episodeNumber} is available`)
  console.log(`  Timing: ${timingStatus}`)

  await alerts.send({
    kind: 'drop',
    show,
    latestSnapshot,
    episodeNumber,
    timingStatus,
    expectedDropAt,
    actualDropAt,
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

  if (!dryRun) {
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
      episodeTitle: latestSnapshot.episode.title?.trim() || null,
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

/** Performs the alerts and state writes for one show's decision. */
async function applyDecision(
  decision: ShowDecision,
  {
    alerts,
    calendarConfig,
    dryRun,
    appBadge,
    show,
    state,
    noteStateChange,
  }: {
    alerts: Alerts
    calendarConfig: GoogleCalendarConfig
    dryRun: boolean
    appBadge: AppBadgeRun
    show: Show
    state: StateFile
    noteStateChange: (reason: string) => void
  }
): Promise<void> {
  const showId = show.id
  const showName = show.title || showId

  switch (decision.kind) {
    case 'previous_season_baseline':
      if (!dryRun) {
        state.shows[showId] = decision.state
      }
      noteStateChange(`previous season baseline ${showName}`)
      console.log('  Baseline: previous season only')
      return

    case 'previous_season_on_provider':
      console.log('  Next drop not out: provider still has the previous season')
      return

    case 'baseline': {
      const { episode } = decision.snapshot
      state.shows[showId] = decision.state
      noteStateChange(`baseline ${showName} ep ${episode.episode}`)
      console.log(
        `  Baseline set to episode ${episode.episode} (${episode.id})`
      )
      return
    }

    case 'episode_alert':
      await announceEpisode({
        alerts,
        calendarConfig,
        dryRun,
        appBadge,
        show,
        showId,
        latestSnapshot: decision.snapshot,
        episodeNumber: decision.episodeNumber,
        expectedDropAt: decision.expectedDropAt,
        state,
        noteStateChange,
      })
      state.shows[showId] = decision.state
      noteStateChange(
        `${decision.catchUp ? 'catch-up episode alert' : 'episode alert'} ${showName} ep ${decision.episodeNumber}`
      )
      return

    case 'still_waiting':
      console.log(
        `  Episode ${decision.episodeNumber} is past its drop; sending still-waiting alert`
      )
      await alerts.send({
        kind: 'still-waiting',
        show,
        episodeNumber: decision.episodeNumber,
        expectedDropAt: decision.expectedDropAt,
        airedAt: decision.airedAt,
        announcedBreak: decision.announcedBreak,
      })
      state.shows[showId] = decision.state
      noteStateChange(
        `still-waiting alert ${showName} ep ${decision.episodeNumber}`
      )
      return

    case 'not_out_yet':
      console.log(
        `  Next drop ep ${decision.episodeNumber} not out yet (latest on ${providerLabel(show.provider)}: ${decision.snapshotEpisode})`
      )
      return
  }
}

export async function checkShows({
  showsPath = SHOWS_PATH,
  statePath = STATE_PATH,
  calendar: calendarConfig = getGoogleCalendarConfigFromEnv(),
  fetchEpisode = fetchLatestEpisode,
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
  const shows = (showsFile.shows ?? []).map(normalizeShowProvider)
  const now = new Date()
  let stateChanged = false
  const stateChangeReasons: string[] = []
  const failedShows: string[] = []
  const snapshotEpisodes = new Map<string, number>()
  const appBadge: AppBadgeRun = { config: appBadgeConfig, drops: [] }

  const noteStateChange = (reason: string) => {
    stateChangeReasons.push(reason)
    stateChanged = true
  }

  const providers = createProviderLookup({
    alerts,
    state,
    now,
    noteStateChange,
    fetchEpisode,
  })

  for (const show of shows) {
    try {
      const showId = show.id
      const providerId = resolveProviderId(show)
      const previousState = getShowState(state, showId)

      console.log(
        `Checking ${show.title || showId} (${providerLabel(show.provider)} ${providerId})...`
      )

      // Before planning: the AniList schedule moves the drop window. Saved now
      // on tracked shows; an untracked show gets it with its baseline below.
      const { airingSchedule, episodesChanged, officialSiteUrl } =
        await refreshAiringSchedule({
          show,
          showState: previousState,
          now,
        })
      if (previousState && airingSchedule) {
        const saveSchedule = shouldSaveAiringSchedule(
          previousState.airingSchedule,
          airingSchedule,
          episodesChanged,
          now
        )
        previousState.airingSchedule = airingSchedule
        if (saveSchedule) {
          noteStateChange(
            episodesChanged
              ? `AniList airing schedule ${show.title || showId}`
              : `AniList airing schedule checked ${show.title || showId}`
          )
        }
      }
      if (
        previousState &&
        officialSiteUrl !== undefined &&
        officialSiteUrl !== previousState.officialSiteUrl
      ) {
        previousState.officialSiteUrl = officialSiteUrl
        noteStateChange(`AniList official site ${show.title || showId}`)
      }

      const plan = planShowLookup({
        show,
        previousState,
        now,
        force,
        airingSchedule,
      })
      if (plan.kind !== 'look_up') {
        logSkippedLookup(plan)
        continue
      }
      if (plan.mode) {
        console.log(
          plan.mode === 'drop_window' ? '  In drop window' : '  In late slot'
        )
      }

      const providerSnapshot = await providers.lookUpEpisode(
        show,
        providerId,
        plan.nextDrop.expectedAt
      )
      if (!providerSnapshot) {
        continue
      }

      const decision = decideShow({
        show,
        previousState,
        snapshot: providerSnapshot,
        nextDrop: plan.nextDrop,
        now,
        airingSchedule,
      })
      if ('snapshotEpisode' in decision && decision.snapshotEpisode > 0) {
        snapshotEpisodes.set(showId, decision.snapshotEpisode)
      }

      await applyDecision(decision, {
        alerts,
        calendarConfig,
        dryRun,
        appBadge,
        show,
        state,
        noteStateChange,
      })
      const savedState = state.shows[showId]
      if (savedState && airingSchedule && !savedState.airingSchedule) {
        savedState.airingSchedule = airingSchedule
      }
      if (
        savedState &&
        officialSiteUrl !== undefined &&
        savedState.officialSiteUrl === undefined
      ) {
        savedState.officialSiteUrl = officialSiteUrl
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

  // Saved so the dashboard keeps a stable status between drop windows.
  for (const [showId, episode] of snapshotEpisodes) {
    const showState = state.shows[showId]
    if (showState && showState.lastSnapshotEpisode !== episode) {
      showState.lastSnapshotEpisode = episode
      noteStateChange(`latest snapshot ${showId} ep ${episode}`)
    }
  }

  const jobResult = await runJobs(
    { shows, state, now, force, dryRun, alerts, calendar: calendarConfig },
    jobs
  )
  if (jobResult.changed) {
    stateChangeReasons.push(...jobResult.reasons)
    stateChanged = true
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
