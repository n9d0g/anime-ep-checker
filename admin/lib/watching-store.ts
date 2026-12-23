import type { ReturningShow } from './awaiting-return'
import {
  cacheKeys,
  readJsonCache,
  replaceBootstrapShow,
  updateJsonCache,
  writeJsonCache,
  type BootstrapCache,
} from './client-cache'
import { searchIndex } from './search-index-store'
import { showToForm } from './show-form'
import type { ShowFormValues, ShowStateSummary } from './types'
import {
  serializeShows,
  showRowKey,
  showRowValues,
  toShowRows,
  type ShowRow,
} from './watching'
import type { PlanToWatchSnapshotEntry, Show } from '@shared/types'

// The Watching list's data and its rules, without React: the rows on screen
// (with any unsaved Setup edits), the rows as last loaded or saved, and each
// show's live state. Every change is an event; the stored copy of the list
// (the bootstrap cache) is written here, nowhere else in the page.

export type ShowStates = Record<string, ShowStateSummary>

/**
 * An episode step's save: pending while the stepper waits to send it, saving
 * while it is sent (the stepper is disabled), then saved or error.
 */
export type EpisodeSaveStatus = 'pending' | 'saving' | 'saved' | 'error' | ''

/** The episode fields a step changes. */
export type EpisodeProgress = Partial<
  Pick<ShowStateSummary, 'watchedEpisode' | 'lastEpisodeNumber'>
>

export interface WatchingState {
  rows: ShowRow[]
  /** The rows as last loaded or saved; null until the first load. */
  savedRows: ShowRow[] | null
  showStates: ShowStates
  /** Plan to watch shows that started airing (for the inbox). */
  airingPlanToWatch: PlanToWatchSnapshotEntry[]
  /** On hold shows whose return was announced (for the inbox). */
  returningShows: ReturningShow[]
  malDown: boolean
  /** The row whose Setup is being saved, if any. */
  savingKey: string | null
  episodeSaveStatus: Record<string, EpisodeSaveStatus>
  /**
   * Each show's state before its unsaved steps (null: it had none), so a
   * failed save can put it back.
   */
  confirmedStates: Record<string, ShowStateSummary | null>
}

export type WatchingEvent =
  | {
      type: 'loaded'
      shows: Show[]
      showStates: ShowStates
      airingPlanToWatch: PlanToWatchSnapshotEntry[]
      returningShows: ReturningShow[]
      /** A background refresh: it never overwrites unsaved edits. */
      silent?: boolean
      /** Read from the stored copy, so nothing is written back. */
      fromCache?: boolean
    }
  | {
      type: 'watchedArrived'
      watchedByShowId: Record<string, number | null>
      malDown: boolean
    }
  /** MAL sync changed shows.json; ignored while there are edits or a save. */
  | { type: 'malSynced'; shows: Show[] }
  | { type: 'malDownSet'; malDown: boolean }
  | {
      type: 'rowEdited'
      key: string
      update: (values: ShowFormValues) => ShowFormValues
    }
  | { type: 'rowAdded'; row: ShowRow }
  /** Drops unsaved Setup edits; a row that was never saved goes away. */
  | { type: 'rowReverted'; key: string }
  | { type: 'saveStarted'; key: string }
  | { type: 'saveEnded' }
  /** The server saved this row's Setup: the row becomes the server's copy. */
  | { type: 'showSaved'; key: string; show: Show; isNew: boolean }
  /** The server changed a show's breaks: other unsaved edits stay. */
  | { type: 'breaksChanged'; show: Show }
  /** The server took the show out of Watching (on screen only). */
  | { type: 'showRemoved'; showId: string }
  /**
   * Patches one show's state; `update` gets undefined for a show with no
   * state yet and returns null to leave it as it is.
   */
  | {
      type: 'stateSummaryPatched'
      showId: string
      update: (current: ShowStateSummary | undefined) => ShowStateSummary | null
    }
  | { type: 'airingPlanToWatchRemoved'; malId: number }
  /** The stepper moved: shown at once, saved after the debounce. */
  | { type: 'episodeStepped'; showId: string; progress: EpisodeProgress }
  | { type: 'episodeSaveStarted'; showId: string }
  /** The save came back: ok with the server's values, or failed. */
  | {
      type: 'episodeSaveSettled'
      showId: string
      ok: true
      progress?: Partial<ShowStateSummary>
    }
  | { type: 'episodeSaveSettled'; showId: string; ok: false }

export function emptyWatchingState(): WatchingState {
  return {
    rows: [],
    savedRows: null,
    showStates: {},
    airingPlanToWatch: [],
    returningShows: [],
    malDown: false,
    savingKey: null,
    episodeSaveStatus: {},
    confirmedStates: {},
  }
}

/** The state of a show the checker hasn't seen yet. */
export function emptyShowState(): ShowStateSummary {
  return { lastEpisodeNumber: '', lastEpisodeTitle: '', lastNotifiedAt: '' }
}

/** Whether an episode step is waiting to be saved or being saved. */
export function hasPendingEpisodeSave(state: WatchingState): boolean {
  return Object.values(state.episodeSaveStatus).some(
    (status) => status === 'pending' || status === 'saving'
  )
}

function isEpisodeUnsettled(state: WatchingState, showId: string): boolean {
  const status = state.episodeSaveStatus[showId]
  return status === 'pending' || status === 'saving'
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record }
  delete next[key]
  return next
}

/** Whether any row differs from what was last loaded or saved. */
export function hasUnsavedEdits(state: WatchingState): boolean {
  return (
    state.savedRows !== null &&
    serializeShows(showRowValues(state.rows)) !==
      serializeShows(showRowValues(state.savedRows))
  )
}

/**
 * A background refresh may replace the rows: no Setup save running, no
 * unsaved edits, and no episode step waiting to be saved.
 */
export function canRefreshSilently(state: WatchingState): boolean {
  return (
    state.savingKey === null &&
    !hasUnsavedEdits(state) &&
    !hasPendingEpisodeSave(state)
  )
}

// Loads never include MAL watched counts, so carry the last known values
// forward instead of resetting badges to grey. A show the checker hasn't seen
// yet has no incoming state; its count is kept too.
export function withKnownWatched(
  incoming: ShowStates,
  current: ShowStates,
  shows: Show[]
): ShowStates {
  const next: ShowStates = {}
  for (const [showId, state] of Object.entries(incoming)) {
    next[showId] = {
      ...state,
      watchedEpisode:
        state.watchedEpisode ?? current[showId]?.watchedEpisode ?? null,
    }
  }
  for (const { id } of shows) {
    const watchedEpisode = current[id]?.watchedEpisode
    if (!next[id] && watchedEpisode != null) {
      next[id] = { ...emptyShowState(), watchedEpisode }
    }
  }
  return next
}

function withLoadedShows(state: WatchingState, shows: Show[]): WatchingState {
  const rows = toShowRows(shows.map(showToForm))
  return { ...state, rows, savedRows: rows }
}

/** MAL's counts on the listed shows, including any the checker hasn't seen yet. */
function withWatched(
  states: ShowStates,
  watchedByShowId: Record<string, number | null>,
  showIds: string[]
): ShowStates {
  const next = { ...states }
  for (const [showId, watched] of Object.entries(watchedByShowId)) {
    if (next[showId] || (watched !== null && showIds.includes(showId))) {
      next[showId] = {
        ...(next[showId] ?? emptyShowState()),
        watchedEpisode: watched,
      }
    }
  }
  return next
}

function withPatchedState(
  states: ShowStates,
  showId: string,
  update: (current: ShowStateSummary | undefined) => ShowStateSummary | null
): ShowStates {
  const patched = update(states[showId])
  return patched ? { ...states, [showId]: patched } : states
}

/** The row's breaks from the server's copy, keeping its other edits. */
function withBreaksOf(
  values: ShowFormValues,
  server: ShowFormValues
): ShowFormValues {
  const { breaks: _old, ...schedule } = values.schedule
  return {
    ...values,
    schedule: server.schedule.breaks
      ? { ...schedule, breaks: server.schedule.breaks }
      : schedule,
  }
}

export function reduce(
  state: WatchingState,
  event: WatchingEvent
): WatchingState {
  switch (event.type) {
    case 'loaded': {
      const next: WatchingState = {
        ...state,
        airingPlanToWatch: event.airingPlanToWatch,
        returningShows: event.returningShows,
        showStates: withKnownWatched(
          event.showStates,
          state.showStates,
          event.shows
        ),
      }
      if (event.silent && !canRefreshSilently(state)) {
        return next
      }
      return withLoadedShows(next, event.shows)
    }
    case 'watchedArrived': {
      // A step not yet saved stays on screen over MAL's older count.
      const watchedByShowId = Object.fromEntries(
        Object.entries(event.watchedByShowId).filter(
          ([showId]) => !isEpisodeUnsettled(state, showId)
        )
      )
      return {
        ...state,
        malDown: event.malDown,
        showStates: withWatched(
          state.showStates,
          watchedByShowId,
          state.rows.map((row) => row.values.id)
        ),
      }
    }
    case 'malSynced':
      return canRefreshSilently(state)
        ? withLoadedShows(state, event.shows)
        : state
    case 'malDownSet':
      return { ...state, malDown: event.malDown }
    case 'rowEdited':
      return {
        ...state,
        rows: state.rows.map((row) =>
          row.key === event.key
            ? { ...row, values: event.update(row.values) }
            : row
        ),
      }
    case 'rowAdded':
      return { ...state, rows: [...state.rows, event.row] }
    case 'rowReverted': {
      const saved = state.savedRows?.find((row) => row.key === event.key)
      return {
        ...state,
        rows: saved
          ? state.rows.map((row) => (row.key === event.key ? saved : row))
          : state.rows.filter((row) => row.key !== event.key),
      }
    }
    case 'saveStarted':
      return { ...state, savingKey: event.key }
    case 'saveEnded':
      return { ...state, savingKey: null }
    case 'showSaved': {
      const values = showToForm(event.show)
      const savedRow = {
        key: event.isNew ? showRowKey(values.id) : event.key,
        values,
      }
      const savedRows = state.savedRows ?? []
      return {
        ...state,
        rows: state.rows.map((row) => (row.key === event.key ? savedRow : row)),
        savedRows: event.isNew
          ? [...savedRows, savedRow]
          : savedRows.map((row) => (row.key === event.key ? savedRow : row)),
      }
    }
    case 'breaksChanged': {
      const server = showToForm(event.show)
      const isShow = (row: ShowRow) => row.values.id === server.id
      return {
        ...state,
        rows: state.rows.map((row) =>
          isShow(row)
            ? { ...row, values: withBreaksOf(row.values, server) }
            : row
        ),
        savedRows:
          state.savedRows?.map((row) =>
            isShow(row) ? { ...row, values: server } : row
          ) ?? null,
      }
    }
    case 'showRemoved': {
      const keep = (row: ShowRow) => row.values.id !== event.showId
      return {
        ...state,
        rows: state.rows.filter(keep),
        savedRows: state.savedRows?.filter(keep) ?? null,
        showStates: without(state.showStates, event.showId),
        episodeSaveStatus: without(state.episodeSaveStatus, event.showId),
        confirmedStates: without(state.confirmedStates, event.showId),
      }
    }
    case 'stateSummaryPatched':
      return {
        ...state,
        showStates: withPatchedState(
          state.showStates,
          event.showId,
          event.update
        ),
      }
    case 'airingPlanToWatchRemoved':
      return {
        ...state,
        airingPlanToWatch: state.airingPlanToWatch.filter(
          (entry) => entry.malId !== event.malId
        ),
      }
    case 'episodeStepped': {
      const { showId } = event
      const current = state.showStates[showId]
      return {
        ...state,
        showStates: {
          ...state.showStates,
          [showId]: { ...(current ?? emptyShowState()), ...event.progress },
        },
        episodeSaveStatus: { ...state.episodeSaveStatus, [showId]: 'pending' },
        // The first step of a run remembers what to go back to.
        confirmedStates: isEpisodeUnsettled(state, showId)
          ? state.confirmedStates
          : { ...state.confirmedStates, [showId]: current ?? null },
      }
    }
    case 'episodeSaveStarted':
      return {
        ...state,
        episodeSaveStatus: {
          ...state.episodeSaveStatus,
          [event.showId]: 'saving',
        },
      }
    case 'episodeSaveSettled': {
      const { showId } = event
      if (!(showId in state.confirmedStates)) {
        return state
      }
      const confirmedStates = without(state.confirmedStates, showId)
      if (event.ok) {
        return {
          ...state,
          showStates: {
            ...state.showStates,
            [showId]: { ...state.showStates[showId], ...event.progress },
          },
          episodeSaveStatus: { ...state.episodeSaveStatus, [showId]: 'saved' },
          confirmedStates,
        }
      }
      const confirmed = state.confirmedStates[showId]
      return {
        ...state,
        showStates: confirmed
          ? { ...state.showStates, [showId]: confirmed }
          : without(state.showStates, showId),
        episodeSaveStatus: { ...state.episodeSaveStatus, [showId]: 'error' },
        confirmedStates,
      }
    }
  }
}

/** Keeps the stored copy of the list in step with an event. */
function persist(
  before: WatchingState,
  after: WatchingState,
  event: WatchingEvent
): void {
  switch (event.type) {
    case 'loaded': {
      if (event.fromCache || (event.silent && !canRefreshSilently(before))) {
        return
      }
      const cachedStates =
        readJsonCache<BootstrapCache>(cacheKeys.bootstrap)?.showStates ?? {}
      writeJsonCache<BootstrapCache>(cacheKeys.bootstrap, {
        shows: event.shows,
        airingPlanToWatch: event.airingPlanToWatch,
        returningShows: event.returningShows,
        showStates: withKnownWatched(
          event.showStates,
          cachedStates,
          event.shows
        ),
      })
      return
    }
    case 'watchedArrived':
      updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) => ({
        ...cached,
        showStates: withWatched(
          cached.showStates ?? {},
          event.watchedByShowId,
          (cached.shows ?? []).map((show) => show.id)
        ),
      }))
      return
    case 'showSaved': {
      const { show } = event
      updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) =>
        event.isNew
          ? { ...cached, shows: [...(cached.shows ?? []), show] }
          : replaceBootstrapShow(cached, show)
      )
      searchIndex.invalidate()
      return
    }
    case 'breaksChanged': {
      const { show } = event
      updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) =>
        replaceBootstrapShow(cached, show)
      )
      return
    }
    case 'stateSummaryPatched':
      updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) => ({
        ...cached,
        showStates: withPatchedState(
          cached.showStates ?? {},
          event.showId,
          event.update
        ),
      }))
      return
    case 'episodeSaveSettled': {
      // Only a saved value reaches the stored copy; a failed step never did.
      const saved = after.showStates[event.showId]
      if (!event.ok || !saved || after === before) {
        return
      }
      updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) => ({
        ...cached,
        showStates: { ...cached.showStates, [event.showId]: saved },
      }))
      return
    }
    default:
      return
  }
}

export type WatchingStore = ReturnType<typeof createWatchingStore>

export function createWatchingStore(initial = emptyWatchingState()) {
  let state = initial
  const listeners = new Set<() => void>()

  return {
    getState: (): WatchingState => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispatch: (event: WatchingEvent): void => {
      const before = state
      state = reduce(state, event)
      persist(before, state, event)
      if (state !== before) {
        for (const listener of listeners) {
          listener()
        }
      }
    },
  }
}
