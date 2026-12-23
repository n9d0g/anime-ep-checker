// The per-show decisions of a check run, as pure functions: given a show, its
// saved state, its AniList refresh, the time and (once looked up) an episode
// snapshot, say what the run should do. `check.ts` performs the I/O around it.
import {
  shouldSaveAiringSchedule,
  type AiringScheduleRefresh,
} from './airing-schedule.ts'
import { resolveEpisodeOffset, toRelativeSnapshot } from './episode-offset.ts'
import {
  getBroadcastAt,
  getDropWindowMode,
  getExpectedDropAt,
  getShowNextDrop,
  isPastWaitingGrace,
  parseEpisodeNumber,
  type DropWindowMode,
} from '../shared/schedule.ts'
import type { EpisodeSnapshot, TimingStatus } from './types.ts'
import type {
  AiringSchedule,
  AnnouncedBreak,
  Show,
  ShowState,
} from '../shared/types.ts'

function createBaselineState(
  latestSnapshot: EpisodeSnapshot,
  options: {
    notifiedAt: string
    episodeOffset?: number | null
  }
): ShowState {
  const { notifiedAt } = options
  return {
    lastEpisodeId: latestSnapshot.episode.id,
    lastEpisodeNumber: String(latestSnapshot.episode.episode ?? ''),
    lastEpisodeTitle: latestSnapshot.episode.title ?? '',
    lastNotifiedAt: notifiedAt,
    seasonId: latestSnapshot.seasonId,
    seasonTitle: latestSnapshot.seasonTitle,
    waitingNotifiedForEpisode: null,
    ...(options.episodeOffset !== undefined
      ? { episodeOffset: options.episodeOffset }
      : {}),
  }
}

function createUpdatedState(
  latestSnapshot: EpisodeSnapshot,
  episodeNumber: number,
  options: {
    notifiedAt: string
    episodeOffset?: number | null
    previousState?: ShowState | null
  }
): ShowState {
  const { notifiedAt } = options
  const episodeOffset =
    options.episodeOffset ?? options.previousState?.episodeOffset ?? undefined

  return {
    // Keep fields owned by other features (MAL score, discussion link,
    // calendar entries); only the episode fields change on a drop.
    ...options.previousState,
    lastEpisodeId: latestSnapshot.episode.id,
    lastEpisodeNumber: String(episodeNumber),
    lastEpisodeTitle: latestSnapshot.episode.title ?? '',
    lastNotifiedAt: notifiedAt,
    seasonId: latestSnapshot.seasonId,
    seasonTitle: latestSnapshot.seasonTitle,
    waitingNotifiedForEpisode: null,
    ...(episodeOffset !== undefined ? { episodeOffset } : {}),
  }
}

function createPreviousSeasonBaseline(
  show: Show,
  notifiedAt: string
): ShowState {
  const beforeStart = Math.max(0, show.schedule.startEpisode - 1)
  return {
    lastEpisodeId: 'previous-season',
    lastEpisodeNumber: String(beforeStart),
    lastEpisodeTitle: '',
    lastNotifiedAt: notifiedAt,
    seasonId: '',
    seasonTitle: '',
    waitingNotifiedForEpisode: null,
  }
}

export function getTimingStatus(
  expectedDropAt: string | null | undefined,
  actualDropAt: string | null | undefined
): TimingStatus {
  if (!expectedDropAt || !actualDropAt) {
    return 'unknown'
  }

  const expected = new Date(expectedDropAt).getTime()
  const actual = new Date(actualDropAt).getTime()
  const diffMinutes = Math.round((actual - expected) / 60_000)

  if (Math.abs(diffMinutes) <= 5) return 'on-time'
  if (diffMinutes < 0) return 'early'
  return 'late'
}

/** A next drop with a known expected time. */
export interface PlannedDrop {
  episode: number
  expectedAt: Date
}

/** Whether to look the show up on its provider this run. */
export type LookupPlan =
  | { kind: 'schedule_ended' }
  | { kind: 'no_expected_time'; episode: number }
  | { kind: 'outside_drop_window'; nextDrop: PlannedDrop }
  | {
      kind: 'look_up'
      nextDrop: PlannedDrop
      /** Null on forced runs, which ignore the drop window. */
      mode: DropWindowMode | null
    }

export function planShowLookup({
  show,
  previousState,
  now,
  force,
  airingSchedule = previousState?.airingSchedule,
}: {
  show: Show
  previousState: ShowState | null
  now: Date
  force: boolean
  /** The show's AniList airing schedule; defaults to the saved one. */
  airingSchedule?: AiringSchedule | null
}): LookupPlan {
  const next = getShowNextDrop(show, previousState, airingSchedule)
  if (!next) {
    return { kind: 'schedule_ended' }
  }
  if (!next.expectedAt) {
    return { kind: 'no_expected_time', episode: next.episode }
  }

  const nextDrop = { episode: next.episode, expectedAt: next.expectedAt }
  if (force) {
    return { kind: 'look_up', nextDrop, mode: null }
  }

  const mode = getDropWindowMode(nextDrop.expectedAt, now)
  if (!mode) {
    return { kind: 'outside_drop_window', nextDrop }
  }
  return { kind: 'look_up', nextDrop, mode }
}

/** What to do with a show after reading its episode snapshot. */
export type ShowDecision =
  /** First sight, and the provider only has last season: record that, no alert. */
  | { kind: 'previous_season_baseline'; state: ShowState }
  /** Tracked, and the provider still only has last season. */
  | { kind: 'previous_season_on_provider' }
  /** First sight, below the next drop: record the snapshot, no alert. */
  | {
      kind: 'baseline'
      snapshot: EpisodeSnapshot
      snapshotEpisode: number
      state: ShowState
    }
  /**
   * The next drop is out: alert `episodeNumber`, then save `state`. A catch-up
   * is the first sight of a show already at or past its next drop, or of a
   * restored show past it, and alerts the snapshot's episode.
   */
  | {
      kind: 'episode_alert'
      catchUp: boolean
      episodeNumber: number
      expectedDropAt: string
      snapshot: EpisodeSnapshot
      snapshotEpisode: number
      state: ShowState
    }
  /** The next drop is 15+ minutes late: send the one still-waiting alert. */
  | {
      kind: 'still_waiting'
      episodeNumber: number
      expectedDropAt: string
      /** AniList's broadcast time if the episode has already aired (provider lag). */
      airedAt: string | null
      /** A pending announced break for this episode. */
      announcedBreak: AnnouncedBreak | null
      snapshotEpisode: number
      state: ShowState
    }
  /** The next drop isn't out yet and needs no alert. */
  | { kind: 'not_out_yet'; episodeNumber: number; snapshotEpisode: number }

type RelativeEpisodeResult =
  | { kind: 'previous_season' }
  | {
      kind: 'snapshot'
      snapshot: EpisodeSnapshot
      /** Offset to remember for this show; undefined when none was learned. */
      episodeOffset: number | undefined
    }

/** Renumbers the provider's snapshot to the show's season numbering. */
function toRelativeEpisodeResult(
  show: Show,
  previousState: ShowState | null,
  raw: EpisodeSnapshot
): RelativeEpisodeResult {
  // AniList's numbers already match the schedule; learning an offset from
  // them would also mis-number later provider snapshots.
  if (raw.seasonNumbered) {
    return { kind: 'snapshot', snapshot: raw, episodeOffset: undefined }
  }

  const knownOffset = previousState?.episodeOffset
  if (knownOffset != null) {
    return {
      kind: 'snapshot',
      snapshot: toRelativeSnapshot(raw, knownOffset),
      episodeOffset: knownOffset,
    }
  }

  const resolved = resolveEpisodeOffset(show, raw)
  if (resolved === null) {
    return { kind: 'previous_season' }
  }

  const snapshot = toRelativeSnapshot(raw, resolved)
  const relativeEpisode = parseEpisodeNumber(snapshot.episode.episode)
  if (relativeEpisode < show.schedule.startEpisode) {
    return { kind: 'previous_season' }
  }

  return { kind: 'snapshot', snapshot, episodeOffset: resolved }
}

/** The snapshot step of `decideShow`: what the episode snapshot means. */
export function decideSnapshot({
  show,
  previousState,
  snapshot: providerSnapshot,
  nextDrop,
  now,
  airingSchedule = previousState?.airingSchedule,
}: {
  show: Show
  previousState: ShowState | null
  /** The provider's episode snapshot, in the provider's numbering. */
  snapshot: EpisodeSnapshot
  /** From `planShowLookup` for the same show and state. */
  nextDrop: PlannedDrop
  now: Date
  /** The show's AniList airing schedule; defaults to the saved one. */
  airingSchedule?: AiringSchedule | null
}): ShowDecision {
  const notifiedAt = now.toISOString()
  const relative = toRelativeEpisodeResult(
    show,
    previousState,
    providerSnapshot
  )

  if (relative.kind === 'previous_season') {
    return previousState
      ? { kind: 'previous_season_on_provider' }
      : {
          kind: 'previous_season_baseline',
          state: createPreviousSeasonBaseline(show, notifiedAt),
        }
  }

  const snapshot = relative.snapshot
  const snapshotEpisode = parseEpisodeNumber(snapshot.episode.episode)
  const episodeOffset =
    previousState?.episodeOffset == null ? relative.episodeOffset : undefined

  if (!previousState) {
    if (snapshotEpisode >= nextDrop.episode) {
      const expectedAt =
        getExpectedDropAt(show.schedule, snapshotEpisode, airingSchedule) ??
        nextDrop.expectedAt
      return {
        kind: 'episode_alert',
        catchUp: true,
        episodeNumber: snapshotEpisode,
        expectedDropAt: expectedAt.toISOString(),
        snapshot,
        snapshotEpisode,
        state: createUpdatedState(snapshot, snapshotEpisode, {
          notifiedAt,
          episodeOffset,
          previousState,
        }),
      }
    }

    return {
      kind: 'baseline',
      snapshot,
      snapshotEpisode,
      state: createBaselineState(snapshot, { notifiedAt, episodeOffset }),
    }
  }

  if (snapshotEpisode >= nextDrop.episode) {
    // Several episodes dropped while it was on hold: one alert, for the latest.
    const catchUp =
      previousState.restored === true && snapshotEpisode > nextDrop.episode
    const episodeNumber = catchUp ? snapshotEpisode : nextDrop.episode
    const expectedAt =
      (catchUp
        ? getExpectedDropAt(show.schedule, episodeNumber, airingSchedule)
        : null) ?? nextDrop.expectedAt
    return {
      kind: 'episode_alert',
      catchUp,
      episodeNumber,
      expectedDropAt: expectedAt.toISOString(),
      snapshot,
      snapshotEpisode,
      state: createUpdatedState(snapshot, episodeNumber, {
        notifiedAt,
        episodeOffset,
        previousState,
      }),
    }
  }

  if (
    isPastWaitingGrace(nextDrop.expectedAt, now) &&
    previousState.waitingNotifiedForEpisode !== nextDrop.episode
  ) {
    const broadcastAt = getBroadcastAt(airingSchedule, nextDrop.episode)
    const announced = previousState.announcedBreak
    return {
      kind: 'still_waiting',
      episodeNumber: nextDrop.episode,
      expectedDropAt: nextDrop.expectedAt.toISOString(),
      airedAt:
        broadcastAt && broadcastAt <= now ? broadcastAt.toISOString() : null,
      announcedBreak:
        announced?.status === 'pending' &&
        announced.episode === nextDrop.episode
          ? announced
          : null,
      snapshotEpisode,
      state: { ...previousState, waitingNotifiedForEpisode: nextDrop.episode },
    }
  }

  return {
    kind: 'not_out_yet',
    episodeNumber: nextDrop.episode,
    snapshotEpisode,
  }
}

/** The alert a show's decision asks the check to send. */
export type ShowAlert =
  | {
      kind: 'drop'
      catchUp: boolean
      latestSnapshot: EpisodeSnapshot
      episodeNumber: number
      timingStatus: TimingStatus
      expectedDropAt: string
      actualDropAt: string | null
    }
  | {
      kind: 'still-waiting'
      episodeNumber: number
      expectedDropAt: string
      airedAt: string | null
      announcedBreak: AnnouncedBreak | null
    }

/** Everything a check run does to one show, decided in one place. */
export interface ShowOutcome {
  /** The show's complete next state; null while it is still untracked. */
  state: ShowState | null
  /** Why the state changed, for the commit message; empty when it didn't. */
  reasons: string[]
  alert: ShowAlert | null
  /** What the snapshot meant; null when the show wasn't looked up. */
  decision: ShowDecision | null
}

/** The refreshed AniList fields on a state the decision made from scratch. */
function withAniList(
  state: ShowState,
  { airingSchedule, officialSiteUrl }: AiringScheduleRefresh
): ShowState {
  return {
    ...state,
    ...(airingSchedule && !state.airingSchedule ? { airingSchedule } : {}),
    ...(officialSiteUrl !== undefined && state.officialSiteUrl === undefined
      ? { officialSiteUrl }
      : {}),
  }
}

/**
 * One show's check, as a pure function: its next state, the reasons it
 * changed and the alert to send. `plan` is from `planShowLookup`; `snapshot`
 * is the provider's episode when the show was looked up, otherwise null.
 */
export function decideShow({
  show,
  previousState,
  aniList,
  plan,
  snapshot,
  now,
}: {
  show: Show
  previousState: ShowState | null
  aniList: AiringScheduleRefresh
  plan: LookupPlan
  snapshot: EpisodeSnapshot | null
  now: Date
}): ShowOutcome {
  const name = show.title || show.id
  const reasons: string[] = []
  const { airingSchedule, episodesChanged, officialSiteUrl } = aniList

  // A tracked show takes the refreshed AniList data whether or not it is
  // looked up; it is worth a commit when the times changed or once a day.
  let base = previousState
  if (base && airingSchedule) {
    if (
      shouldSaveAiringSchedule(
        base.airingSchedule,
        airingSchedule,
        episodesChanged,
        now
      )
    ) {
      reasons.push(
        episodesChanged
          ? `AniList airing schedule ${name}`
          : `AniList airing schedule checked ${name}`
      )
    }
    base = { ...base, airingSchedule }
  }
  if (
    base &&
    officialSiteUrl !== undefined &&
    officialSiteUrl !== base.officialSiteUrl
  ) {
    base = { ...base, officialSiteUrl }
    reasons.push(`AniList official site ${name}`)
  }

  if (plan.kind !== 'look_up' || !snapshot) {
    return { state: base, reasons, alert: null, decision: null }
  }

  const decision = decideSnapshot({
    show,
    previousState: base,
    snapshot,
    nextDrop: plan.nextDrop,
    now,
    airingSchedule,
  })

  let state: ShowState | null = base
  let alert: ShowAlert | null = null
  switch (decision.kind) {
    case 'previous_season_baseline':
      state = withAniList(decision.state, aniList)
      reasons.push(`previous season baseline ${name}`)
      break
    case 'previous_season_on_provider':
    case 'not_out_yet':
      break
    case 'baseline':
      state = withAniList(decision.state, aniList)
      reasons.push(`baseline ${name} ep ${decision.snapshot.episode.episode}`)
      break
    case 'episode_alert': {
      const actualDropAt = decision.snapshot.episode.availableAt ?? null
      state = withAniList(decision.state, aniList)
      reasons.push(
        `${decision.catchUp ? 'catch-up episode alert' : 'episode alert'} ${name} ep ${decision.episodeNumber}`
      )
      alert = {
        kind: 'drop',
        catchUp: decision.catchUp,
        latestSnapshot: decision.snapshot,
        episodeNumber: decision.episodeNumber,
        timingStatus: getTimingStatus(decision.expectedDropAt, actualDropAt),
        expectedDropAt: decision.expectedDropAt,
        actualDropAt,
      }
      break
    }
    case 'still_waiting':
      state = decision.state
      reasons.push(`still-waiting alert ${name} ep ${decision.episodeNumber}`)
      alert = {
        kind: 'still-waiting',
        episodeNumber: decision.episodeNumber,
        expectedDropAt: decision.expectedDropAt,
        airedAt: decision.airedAt,
        announcedBreak: decision.announcedBreak,
      }
      break
  }

  // The snapshot covered whatever dropped on hold; later drops alert as usual.
  if (
    state?.restored &&
    'snapshotEpisode' in decision &&
    decision.snapshotEpisode > 0
  ) {
    const { restored: _restored, ...rest } = state
    state = rest
    reasons.push(`checked ${name} after its hold`)
  }

  // Saved so the dashboard keeps a stable status between drop windows.
  if (
    state &&
    'snapshotEpisode' in decision &&
    decision.snapshotEpisode > 0 &&
    state.lastSnapshotEpisode !== decision.snapshotEpisode
  ) {
    state = { ...state, lastSnapshotEpisode: decision.snapshotEpisode }
    reasons.push(`latest snapshot ${show.id} ep ${decision.snapshotEpisode}`)
  }

  return { state, reasons, alert, decision }
}
