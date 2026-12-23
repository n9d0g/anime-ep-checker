import {
  dispatchCheckWorkflow,
  readRepoFiles,
  updateRepoFiles,
  type RepoFiles,
  type RepoFileVersions,
} from './github'
import {
  completeMalAnime,
  MalConfigError,
  setMalAnimeListStatus,
  setMalWatchingStatus,
} from './mal'
import { normalizeShow } from './normalize-show'
import { uniqueShowId } from './ptw-watch'
import type {
  OnHoldSnapshotEntry,
  Show,
  ShowState,
  StateFile,
} from '@shared/types'
import type { ShowFormValues } from './types'

// A Move takes a show from one list to another with MyAnimeList kept in step
// (GLOSSARY.md). Every move runs in the same order: read the repo and check
// the show is on its source list, update MAL, commit, dispatch the check. A
// MAL failure moves nothing; a failed commit after MAL is safe to retry,
// because every MAL write here can be repeated. A move whose show is already
// at its destination changes nothing.

type MovePath = 'shows.json' | 'state.json'
type MoveFiles = Pick<RepoFiles, MovePath>
const MOVE_PATHS: MovePath[] = ['shows.json', 'state.json']

/** What a move would write, or `files: null` when the show is already there. */
export interface MovePlan {
  show: Show
  files: Partial<MoveFiles> | null
  /** A move into Watching found the show already there and kept that copy. */
  alreadyWatching: boolean
}

export interface MoveResult {
  changed: boolean
  show: Show
  alreadyWatching: boolean
  versions: RepoFileVersions<MovePath>
  /** File versions the commit started from (the read versions if nothing changed). */
  versionsBefore: RepoFileVersions<MovePath>
  workflowTriggered: boolean
}

/** MyAnimeList refused or failed the update, so nothing moved. */
export class MalNotUpdatedError extends Error {
  constructor(cause: unknown) {
    super(`MyAnimeList didn't update, so nothing moved: ${reason(cause)}`, {
      cause,
    })
  }
}

/** MyAnimeList is updated but the commit failed; repeating the move fixes it. */
export class MoveNotSavedError extends Error {
  constructor(cause: unknown) {
    super(
      `MyAnimeList is updated but the save failed. Try again. (${reason(cause)})`,
      { cause }
    )
  }
}

/** HTTP status for an error thrown by a move. */
export function moveErrorStatus(error: unknown): number {
  if (error instanceof MalNotUpdatedError) return 502
  if (error instanceof MoveNotSavedError) return 500
  return 400
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// Plans: the pure file changes behind each move.

const byTitle = (a: { show: Show }, b: { show: Show }) =>
  a.show.title.localeCompare(b.show.title, undefined, { sensitivity: 'base' })

export function planPutOnHold(
  files: MoveFiles,
  showId: string,
  now: Date
): MovePlan {
  const shows = files['shows.json'].shows ?? []
  const state = files['state.json']
  const held = state.meta?.onHold?.entries ?? []

  const show = shows.find((entry) => entry.id === showId)
  if (!show) {
    const already = held.find((entry) => entry.show.id === showId)
    if (already)
      return { show: already.show, files: null, alreadyWatching: false }
    throw new Error(`Show not found in Watching: ${showId}`)
  }

  const heldAt = now.toISOString()
  const entries = [
    ...held.filter((entry) => entry.show.id !== showId),
    { show, heldAt, ...heldState(state.shows?.[showId]) },
  ].sort(byTitle)

  return {
    show,
    alreadyWatching: false,
    files: {
      'shows.json': {
        ...files['shows.json'],
        shows: shows.filter((entry) => entry.id !== showId),
      },
      'state.json': {
        ...state,
        meta: { ...state.meta, onHold: { updatedAt: heldAt, entries } },
      },
    },
  }
}

/**
 * The checker's state kept with a held show, because the cleanup run deletes
 * it. The cleanup also deletes the show's Calendar events, so not those.
 */
function heldState(
  current: ShowState | undefined
): Pick<OnHoldSnapshotEntry, 'state'> {
  return current ? { state: { ...current, googleCalendarEvents: null } } : {}
}

export function planRestore(
  files: MoveFiles,
  showId: string,
  now: Date
): MovePlan {
  const shows = files['shows.json'].shows ?? []
  const held = files['state.json'].meta?.onHold?.entries ?? []

  const entry = held.find((item) => item.show.id === showId)
  const show = entry?.show
  if (!show) {
    const watching = shows.find((entry) => entry.id === showId)
    if (watching) return { show: watching, files: null, alreadyWatching: true }
    throw new Error(`On-hold entry not found: ${showId}`)
  }
  if (!show.malId || show.malId < 1) {
    throw new Error('Show must have a MAL ID to restore to watching')
  }

  const plan = intoWatching(files, show, now)
  const state = plan.files?.['state.json']
  // State still there means the cleanup hasn't run, and it's the newer copy.
  const saved = state?.shows?.[showId] ?? entry.state
  if (!state || !saved || plan.alreadyWatching) return plan

  return {
    ...plan,
    files: {
      ...plan.files,
      'state.json': {
        ...state,
        shows: { ...state.shows, [showId]: { ...saved, restored: true } },
      },
    },
  }
}

/** The Plan to watch show to start watching, as the request describes it. */
export interface StartWatchingInput {
  malId: number
  title: string
  titleEnglish?: string
  provider: NonNullable<ShowFormValues['provider']>
  crunchyrollUrl?: string
  netflixUrl?: string
  disneyUrl?: string
  schedule: ShowFormValues['schedule']
}

export function planStartWatching(
  files: MoveFiles,
  input: StartWatchingInput,
  now = new Date()
): MovePlan {
  const shows = files['shows.json'].shows ?? []
  const meta = files['state.json'].meta
  const existing = shows.find((entry) => entry.malId === input.malId)

  if (existing) return intoWatching(files, existing, now)

  const onPlanToWatch = (meta?.planToWatch?.entries ?? []).some(
    (entry) => entry.malId === input.malId
  )
  if (!onPlanToWatch) {
    throw new Error(`${input.title} is not on Plan to watch any more`)
  }

  const show = normalizeShow({
    id: uniqueShowId(
      input.title,
      input.malId,
      shows.map((entry) => entry.id)
    ),
    title: input.title.trim(),
    titleEnglish: input.titleEnglish?.trim() || undefined,
    provider: input.provider,
    crunchyrollUrl: input.crunchyrollUrl ?? '',
    seriesId: '',
    netflixUrl: input.netflixUrl ?? '',
    netflixId: '',
    disneyUrl: input.disneyUrl ?? '',
    disneyId: '',
    malId: String(input.malId),
    redditSearchTitle: '',
    officialNewsUrl: '',
    schedule: input.schedule,
  })

  return intoWatching(files, show, now)
}

/**
 * Puts a show in Watching (keeping a copy already there) and clears it from
 * every other list: On hold, Plan to watch and its alert. Files are null when
 * the show is already in Watching and on no other list.
 */
function intoWatching(files: MoveFiles, show: Show, now: Date): MovePlan {
  const shows = files['shows.json'].shows ?? []
  const state = files['state.json']
  const meta = state.meta ?? {}
  const malId = show.malId

  const sameShow = (entry: Show) =>
    entry.id === show.id || (malId !== undefined && entry.malId === malId)
  const existing = shows.find(sameShow)

  const held = meta.onHold?.entries ?? []
  const keptHeld = held.filter((entry) => !sameShow(entry.show))
  const ptw = meta.planToWatch?.entries ?? []
  const keptPtw = ptw.filter((entry) => entry.malId !== malId)
  const alertKey = String(malId)
  const hasAlert =
    malId !== undefined && alertKey in (meta.planToWatchAlerts ?? {})

  const clearsOtherLists =
    keptHeld.length !== held.length || keptPtw.length !== ptw.length || hasAlert
  if (existing && !clearsOtherLists) {
    return { show: existing, files: null, alreadyWatching: true }
  }

  const nextMeta: NonNullable<StateFile['meta']> = { ...meta }
  if (meta.onHold && keptHeld.length !== held.length) {
    nextMeta.onHold = { updatedAt: now.toISOString(), entries: keptHeld }
  }
  if (meta.planToWatch && keptPtw.length !== ptw.length) {
    nextMeta.planToWatch = { ...meta.planToWatch, entries: keptPtw }
  }
  if (hasAlert) {
    const { [alertKey]: _cleared, ...alerts } = meta.planToWatchAlerts!
    nextMeta.planToWatchAlerts = alerts
  }

  return {
    show: existing ?? show,
    alreadyWatching: Boolean(existing),
    files: {
      'shows.json': existing
        ? files['shows.json']
        : { ...files['shows.json'], shows: [...shows, show] },
      'state.json': { ...state, meta: nextMeta },
    },
  }
}

/** Finish only changes shows.json: the cleanup run clears the show's state. */
export function planFinish(files: MoveFiles, showId: string): MovePlan {
  const shows = files['shows.json'].shows ?? []
  const show = shows.find((entry) => entry.id === showId)
  if (!show) {
    throw new Error(`Show not found in Watching: ${showId}`)
  }
  return {
    show,
    alreadyWatching: false,
    files: {
      'shows.json': {
        ...files['shows.json'],
        shows: shows.filter((entry) => entry.id !== showId),
      },
    },
  }
}

// Moves.

function requireMalId(show: Show): number {
  if (!show.malId || show.malId < 1) {
    throw new Error(`${show.title} has no MAL ID`)
  }
  return show.malId
}

export async function putOnHold({
  showId,
  now = new Date(),
}: {
  showId: string
  now?: Date
}): Promise<MoveResult> {
  return runMove({
    plan: (files) => planPutOnHold(files, showId, now),
    updateMal: (show) => setMalAnimeListStatus(requireMalId(show), 'on_hold'),
    message: `chore: put ${showId} on hold`,
    forceCheck: false,
  })
}

export async function restore({
  showId,
  now = new Date(),
}: {
  showId: string
  now?: Date
}): Promise<MoveResult> {
  return runMove({
    plan: (files) => planRestore(files, showId, now),
    updateMal: (show) => setMalWatchingStatus(requireMalId(show)),
    message: `chore: restore ${showId} from on hold to watching`,
    forceCheck: true,
  })
}

export async function startWatching(
  input: StartWatchingInput,
  now = new Date()
): Promise<MoveResult> {
  return runMove({
    plan: (files) => planStartWatching(files, input, now),
    updateMal: () => setMalWatchingStatus(input.malId),
    message: `chore: move ${input.title} from plan-to-watch to watching`,
    forceCheck: true,
  })
}

export async function finish({
  showId,
  score,
  now = new Date(),
}: {
  showId: string
  score: number
  now?: Date
}): Promise<MoveResult> {
  if (!Number.isInteger(score) || score < 1 || score > 10) {
    throw new Error('score must be an integer from 1 to 10')
  }
  return await runMove({
    plan: (files) => planFinish(files, showId),
    updateMal: (show) => completeMalAnime(requireMalId(show), score, now),
    message: `chore: complete ${showId} on MAL`,
    forceCheck: false,
  })
}

async function runMove({
  plan,
  updateMal,
  message,
  forceCheck,
}: {
  plan: (files: MoveFiles) => MovePlan
  updateMal: (show: Show) => Promise<unknown>
  message: string
  /** Forced for moves into Watching; a cleanup run for moves out. */
  forceCheck: boolean
}): Promise<MoveResult> {
  const read = await readRepoFiles(MOVE_PATHS)
  const first = plan(read.files)
  const unchanged = (result: Pick<MovePlan, 'show' | 'alreadyWatching'>) => ({
    changed: false,
    show: result.show,
    alreadyWatching: result.alreadyWatching,
    versions: read.versions,
    versionsBefore: read.versions,
    workflowTriggered: false,
  })
  if (!first.files) return unchanged(first)

  try {
    await updateMal(first.show)
  } catch (error) {
    if (error instanceof MalConfigError) throw error
    throw new MalNotUpdatedError(error)
  }

  let latest = first
  let versionsBefore = read.versions
  let update: Awaited<ReturnType<typeof updateRepoFiles<MovePath>>>
  try {
    update = await updateRepoFiles(
      MOVE_PATHS,
      (files, versions) => {
        versionsBefore = versions
        latest = plan(files)
        return latest.files
      },
      message
    )
  } catch (error) {
    throw new MoveNotSavedError(error)
  }
  if (!update.committed) return unchanged(latest)

  let workflowTriggered = true
  try {
    await dispatchCheckWorkflow(forceCheck)
  } catch (error) {
    console.warn(
      `Failed to dispatch ${forceCheck ? 'forced' : 'cleanup'} check workflow:`,
      error
    )
    workflowTriggered = false
  }

  return {
    changed: true,
    show: latest.show,
    alreadyWatching: latest.alreadyWatching,
    versions: update.versions,
    versionsBefore,
    workflowTriggered,
  }
}
