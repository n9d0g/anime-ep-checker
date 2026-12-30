// The checker's jobs: everything a check run does besides looking shows up on
// their providers. The cron gate (should-run.ts) runs the check when any job
// is due, and the check runs the jobs that are due, so both read the same due
// rules here. Imported by the gate on plain Node: keep it npm-free (ADR 0002).
import type { Alerts } from './alerts.ts'
import { syncAnnouncedBreaks } from './announced-breaks.ts'
import { syncWatchingDashboard } from './discord-dashboard.ts'
import type { GoogleCalendarConfig } from './google-calendar-api.ts'
import {
  clearGoogleCalendarEventsForShow,
  syncGoogleCalendarEvents,
} from './google-calendar.ts'
import { syncKarmaRanking } from './karma-ranking.ts'
import { syncMalScoreAlerts } from './mal-score.ts'
import { syncMalStatusAlerts } from './mal-status.ts'
import { syncPlanToWatchAlerts } from './plan-to-watch.ts'
import { syncPlatforms } from './platforms.ts'
import {
  planRankingPostCheck,
  syncRedditUserFeeds,
  type FetchFeed,
} from './reddit-feeds.ts'
import { syncRelatedAnimeAlerts } from './related-anime.ts'
import { syncReturnAnnouncements } from './return-announcements.ts'
import { isAnnouncementCheckDue } from '../shared/announced-break.ts'
import {
  getPendingKarmaRankingWeek,
  isKarmaRankingPollSlot,
} from '../shared/karma-ranking.ts'
import {
  hasOrphanedShows,
  needsPlanToWatchCheck,
  needsPlatformsCheck,
  needsRelatedAnimeCheck,
  needsReturnCheck,
} from '../shared/schedule.ts'
import type { PlatformsFile } from '../shared/platforms.ts'
import type { Show, StateFile } from '../shared/types.ts'

/** What a due rule reads. */
export interface DueContext {
  shows: Show[]
  state: StateFile
  now: Date
  /** A forced run (`--force`, the admin's check button). Each rule says how it treats it. */
  force: boolean
  /** Reads a ranking-post feed; faked in tests. */
  fetchFeed?: FetchFeed
}

/** What a job's run step gets. */
export interface RunContext extends DueContext {
  alerts: Alerts
  dryRun: boolean
  calendar: GoogleCalendarConfig
  /** platforms.json; the Platforms job updates it in place. */
  platforms: PlatformsFile
}

export interface JobResult {
  changed: boolean
  reasons: string[]
}

/**
 * A job that runs when its due rule returns a plan. `false` or `null` means
 * not due; anything else is due and is handed to `run`.
 */
export interface DueJob<Plan = unknown> {
  name: string
  piggyback?: false
  /** Logged by the gate when the job is due. */
  reason: string
  due(context: DueContext): Plan | false | null | Promise<Plan | false | null>
  run(context: RunContext, plan: Plan): Promise<JobResult>
}

/**
 * A job with no due rule: it runs on every check run, after the due jobs, and
 * never causes a run by itself. It only happens when a drop window or a due
 * job triggers a run.
 */
export interface PiggybackJob {
  name: string
  piggyback: true
  run(context: RunContext): Promise<JobResult>
}

export type Job = DueJob | PiggybackJob

function dueJob<Plan>(job: DueJob<Plan>): DueJob {
  return job as DueJob
}

const unchanged: JobResult = { changed: false, reasons: [] }

function getDiscordDashboardConfigFromEnv() {
  return {
    botToken: process.env.DISCORD_BOT_TOKEN,
    watchingChannelId: process.env.DISCORD_WATCHING_CHANNEL_ID,
  }
}

/** The check runs these in order; a failure is logged and the next runs. */
export const JOBS: Job[] = [
  {
    name: 'MAL status',
    piggyback: true,
    run: ({ state, alerts, now }) =>
      syncMalStatusAlerts({ state, alerts, now }),
  },
  dueJob({
    name: 'Plan to watch',
    reason: 'Plan-to-watch check is due (24h cadence).',
    /** Daily. Force runs it: one MAL request. */
    due: ({ state, now, force }) => force || needsPlanToWatchCheck(state, now),
    run: ({ state, alerts, now, dryRun }) =>
      syncPlanToWatchAlerts({ state, alerts, now, dryRun }),
  }),
  dueJob({
    name: 'Return announcements',
    reason: 'Return check is due for shows awaiting return (24h cadence).',
    /**
     * Daily while a show is awaiting return. Force doesn't run it: marking a
     * show awaiting return clears the last check, so it runs next anyway.
     */
    due: ({ state, now }) => needsReturnCheck(state, now),
    run: ({ state, alerts, now }) =>
      syncReturnAnnouncements({ state, alerts, now }),
  }),
  dueJob({
    name: 'Related anime',
    reason: 'Related anime check is due (weekly, Sundays).',
    /**
     * Once on Sundays. Force doesn't run it: the admin forces a check on every
     * show edit, and this makes one MAL request per completed title.
     */
    due: ({ state, now }) => needsRelatedAnimeCheck(state, now),
    run: ({ state, alerts, now, dryRun }) =>
      syncRelatedAnimeAlerts({ state, alerts, now, dryRun }),
  }),
  dueJob({
    name: 'Karma ranking',
    reason: 'Karma ranking is due (weekly, Sunday evenings).',
    /**
     * Sunday from 20:00 through Monday (Eastern), every 30 minutes until
     * sent. Force skips the 30-minute slot, never the week.
     */
    due: ({ state, now, force }) =>
      getPendingKarmaRankingWeek(state, now) !== null &&
      (force || isKarmaRankingPollSlot(now)),
    run: ({ state, alerts, now }) => syncKarmaRanking({ state, alerts, now }),
  }),
  dueJob({
    name: 'Ranking posts',
    reason: 'Ranking post check needed (new post, stale feed or baseline).',
    /** See `planRankingPostCheck`. Force reads every feed. */
    due: ({ state, now, force, fetchFeed }) =>
      planRankingPostCheck({ state, now, force, fetchFeed }),
    run: ({ state, alerts, now, dryRun, fetchFeed }, feeds) =>
      syncRedditUserFeeds({ state, alerts, feeds, now, dryRun, fetchFeed }),
  }),
  dueJob({
    name: 'Announced breaks',
    reason: 'Announced-break check is due for at least one show.',
    /**
     * When any show's announcement check is due. Force doesn't run it: the
     * admin forces a check on every show edit, and each read fetches the
     * show's official site.
     */
    due: ({ shows, state, now }) =>
      shows.some((show) =>
        isAnnouncementCheckDue(show, state.shows[show.id], now)
      ),
    run: ({ shows, state, alerts, now }) =>
      syncAnnouncedBreaks({ shows, state, alerts, now }),
  }),
  dueJob({
    name: 'Platforms',
    reason: 'Platforms check is due (24h cadence).',
    /**
     * Daily. Force doesn't run it: the admin forces a check on every show
     * edit, and this downloads the 7.6 MB MAL-to-TMDB list.
     */
    due: ({ state, now }) => needsPlatformsCheck(state, now),
    run: ({ shows, state, platforms, now, dryRun }) =>
      syncPlatforms({ shows, state, platforms, now, dryRun }),
  }),
  dueJob({
    name: 'Removed show cleanup',
    reason: 'Removed show still present in state; running cleanup.',
    /** Whenever a removed show is still in state; force changes nothing. */
    due: ({ shows, state }) => hasOrphanedShows(shows, state),
    run: async ({ shows, state, calendar, dryRun }) => {
      const reasons: string[] = []
      for (const showId of Object.keys(state.shows)) {
        if (shows.some((show) => show.id === showId)) {
          continue
        }

        console.log(`Untracking removed show ${showId}...`)
        try {
          await clearGoogleCalendarEventsForShow(
            calendar,
            showId,
            state,
            dryRun
          )
        } catch (error) {
          console.warn(
            `Google Calendar cleanup failed for ${showId}: ${
              error instanceof Error ? error.message : error
            }`
          )
        }

        if (dryRun) {
          reasons.push(`would untrack ${showId}`)
          continue
        }
        delete state.shows[showId]
        reasons.push(`untracked ${showId}`)
      }
      return { changed: reasons.length > 0, reasons }
    },
  }),
  {
    name: 'MAL scores',
    piggyback: true,
    run: async ({ shows, state, alerts, now, dryRun }) =>
      dryRun ? unchanged : syncMalScoreAlerts({ shows, state, alerts, now }),
  },
  {
    name: 'Watching dashboard',
    piggyback: true,
    run: async ({ shows, state, now, dryRun }) =>
      dryRun
        ? unchanged
        : syncWatchingDashboard({
            config: getDiscordDashboardConfigFromEnv(),
            shows,
            state,
            now,
            dryRun,
          }),
  },
  {
    name: 'Google Calendar',
    piggyback: true,
    run: async ({ shows, state, now, dryRun, calendar }) => {
      if (dryRun) return unchanged
      const changed = await syncGoogleCalendarEvents({
        config: calendar,
        shows,
        state,
        now,
        dryRun,
      })
      return changed
        ? { changed, reasons: ['Google Calendar events updated'] }
        : unchanged
    },
  },
]

/** The due jobs' names and plans, for the gate. */
export async function findDueJobs(
  context: DueContext,
  jobs: Job[] = JOBS
): Promise<DueJob[]> {
  const due: DueJob[] = []
  for (const job of jobs) {
    if (job.piggyback) continue
    const plan = await job.due(context)
    if (plan !== false && plan !== null) {
      due.push(job)
    }
  }
  return due
}

/**
 * Runs the jobs in order. A due job's rule is read just before it runs, on
 * the state as the run has left it (a drop alert this run can make an
 * announcement check due). One failure is logged and the rest still run.
 * Returns the names of the due jobs that ran.
 */
export async function runJobs(
  context: RunContext,
  jobs: Job[] = JOBS
): Promise<JobResult & { ran: string[] }> {
  const reasons: string[] = []
  const ran: string[] = []
  let changed = false

  for (const job of jobs) {
    try {
      let result: JobResult
      if (job.piggyback) {
        result = await job.run(context)
      } else {
        const plan = await job.due(context)
        if (plan === false || plan === null) continue
        ran.push(job.name)
        result = await job.run(context, plan)
      }
      if (result.changed) {
        changed = true
        reasons.push(...result.reasons)
      }
    } catch (error) {
      console.warn(
        `${job.name} failed: ${error instanceof Error ? error.message : error}`
      )
    }
  }

  return { changed, reasons, ran }
}
