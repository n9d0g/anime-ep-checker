import { apiFetch } from './api-fetch'
import type { ReturningShow } from './awaiting-return'
import {
  cacheKeys,
  updateJsonCache,
  withoutBootstrapShow,
  withoutOnHoldEntry,
  withoutPtwEntry,
  type BootstrapCache,
} from './client-cache'
import { searchIndex } from './search-index-store'
import { easternDateString } from './time'
import type { ShowFormValues, WatchedEntry, WatchedList } from './types'
import type {
  OnHoldSnapshot,
  OnHoldSnapshotEntry,
  PlanToWatchSnapshot,
  PlanToWatchSnapshotEntry,
  Show,
} from '@shared/types'

// The client side of a Move (lib/moves.ts on the server): each function makes
// the request, then takes the show off every stored list it left, puts it on
// the one it went to and invalidates search. Pages update the list they have
// on screen and show the returned message.

/** What a move into Watching (Start watching or Restore) reports. */
export interface MoveToWatchingResult {
  show?: Show
  alreadyWatching?: boolean
  workflowTriggered?: boolean
}

/** What a move out of Watching (Put on hold or Finish) reports. */
export interface MoveOutOfWatchingResult {
  show?: Show
  changed?: boolean
  cleanupTriggered?: boolean
}

export type MoveOutcome<T> = T & { message: string }

const CLEANUP_NOT_STARTED =
  "The Discord and calendar cleanup couldn't start; the next scheduled check will do it."

/** The toast after a move into Watching, by what the server did. */
export function moveToWatchingMessage(result: MoveToWatchingResult): string {
  if (result.alreadyWatching) {
    return 'Already in Watching.'
  }
  return result.workflowTriggered
    ? 'Moved to watching. The dashboard will refresh shortly.'
    : "Moved to Watching, but the check couldn't start. The next scheduled check will pick it up."
}

function intoWatchingCache(show: Show | undefined) {
  if (!show) return
  updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) =>
    cached.shows.some((item) => item.id === show.id)
      ? cached
      : { ...cached, shows: [...cached.shows, show] }
  )
}

function byTitle(a: OnHoldSnapshotEntry, b: OnHoldSnapshotEntry): number {
  return a.show.title.localeCompare(b.show.title, undefined, {
    sensitivity: 'base',
  })
}

/**
 * Start watching: Plan to watch → Watching, marked watching on MAL first.
 * Offered on the Plan to watch page and in the Watching inbox.
 */
export async function startWatching(
  entry: PlanToWatchSnapshotEntry,
  values: ShowFormValues
): Promise<MoveOutcome<MoveToWatchingResult>> {
  const result = await apiFetch<MoveToWatchingResult>('/api/ptw/watch', {
    method: 'POST',
    json: {
      malId: entry.malId,
      title: entry.title,
      titleEnglish: entry.titleEnglish,
      provider: values.provider,
      crunchyrollUrl: values.crunchyrollUrl,
      netflixUrl: values.netflixUrl,
      disneyUrl: values.disneyUrl,
      schedule: values.schedule,
    },
    errorMessage: 'Failed to move show to watching',
  })

  updateJsonCache<PlanToWatchSnapshot>(cacheKeys.ptw, (cached) =>
    withoutPtwEntry(cached, entry.malId)
  )
  updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) => ({
    ...cached,
    airingPlanToWatch: (cached.airingPlanToWatch ?? []).filter(
      (airing) => airing.malId !== entry.malId
    ),
  }))
  // A show moved in from On hold (same MAL id) leaves On hold too.
  if (result.show) {
    const showId = result.show.id
    updateJsonCache<OnHoldSnapshot>(cacheKeys.onHold, (cached) =>
      withoutOnHoldEntry(cached, showId)
    )
  }
  intoWatchingCache(result.show)
  searchIndex.invalidate()
  return { ...result, message: moveToWatchingMessage(result) }
}

/** Restore: On hold → Watching, marked watching on MAL first. */
export async function restore(
  showId: string
): Promise<MoveOutcome<MoveToWatchingResult>> {
  const result = await apiFetch<MoveToWatchingResult>('/api/on-hold', {
    method: 'POST',
    json: { showId },
    errorMessage: 'Failed to restore to watching',
  })

  updateJsonCache<OnHoldSnapshot>(cacheKeys.onHold, (cached) =>
    withoutOnHoldEntry(cached, showId)
  )
  updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) => ({
    ...cached,
    returningShows: (cached.returningShows ?? []).filter(
      (returning: ReturningShow) => returning.entry.show.id !== showId
    ),
  }))
  if (result.show?.malId) {
    const malId = result.show.malId
    updateJsonCache<PlanToWatchSnapshot>(cacheKeys.ptw, (cached) =>
      withoutPtwEntry(cached, malId)
    )
  }
  intoWatchingCache(result.show)
  searchIndex.invalidate()
  return { ...result, message: moveToWatchingMessage(result) }
}

/** Put on hold: Watching → On hold, marked on hold on MAL first. */
export async function putOnHold(
  showId: string
): Promise<MoveOutcome<MoveOutOfWatchingResult>> {
  const result = await apiFetch<MoveOutOfWatchingResult>('/api/mal/on-hold', {
    method: 'POST',
    json: { showId },
    errorMessage: 'Failed to put show on hold',
  })

  updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) =>
    withoutBootstrapShow(cached, showId)
  )
  const show = result.show
  if (show) {
    const entry: OnHoldSnapshotEntry = {
      show,
      heldAt: new Date().toISOString(),
    }
    updateJsonCache<OnHoldSnapshot>(cacheKeys.onHold, (cached) =>
      cached.entries.some((item) => item.show.id === showId)
        ? cached
        : { ...cached, entries: [...cached.entries, entry].sort(byTitle) }
    )
  }
  searchIndex.invalidate()

  const message =
    result.changed === false
      ? 'Already on hold.'
      : result.cleanupTriggered
        ? 'On hold on MAL. Discord and calendar cleanup will run shortly.'
        : `On hold on MAL. ${CLEANUP_NOT_STARTED}`
  return { ...result, message }
}

/**
 * The Watched entry for a show just finished, until the next fetch brings
 * MAL's full one (cover, genres and so on).
 */
function finishedEntry(show: Show, score: number, now: Date): WatchedEntry {
  return {
    malId: show.malId!,
    title: show.title,
    ...(show.titleEnglish ? { titleEnglish: show.titleEnglish } : {}),
    coverUrl: null,
    mediaType: null,
    numEpisodes: show.schedule?.episodeCount ?? null,
    episodeDurationSec: null,
    season: null,
    meanScore: null,
    genres: [],
    studios: [],
    score,
    startedAt: null,
    finishedAt: easternDateString(now),
    updatedAt: now.toISOString(),
    timesRewatched: 0,
  }
}

/** Finish: Watching → Watched, completed on MAL with a score first. */
export async function finish(
  showId: string,
  score: number
): Promise<MoveOutcome<MoveOutOfWatchingResult>> {
  const result = await apiFetch<MoveOutOfWatchingResult>('/api/mal/complete', {
    method: 'POST',
    json: { showId, score },
    errorMessage: 'Failed to mark show completed',
  })

  updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) =>
    withoutBootstrapShow(cached, showId)
  )
  const show = result.show
  if (show?.malId) {
    const entry = finishedEntry(show, score, new Date())
    updateJsonCache<WatchedList>(cacheKeys.watched, (cached) => ({
      ...cached,
      entries: [
        entry,
        ...cached.entries.filter((item) => item.malId !== entry.malId),
      ],
    }))
  }
  searchIndex.invalidate()

  const message = result.cleanupTriggered
    ? 'Marked completed on MAL. Discord and calendar cleanup will run shortly.'
    : `Marked completed on MAL. ${CLEANUP_NOT_STARTED}`
  return { ...result, message }
}
