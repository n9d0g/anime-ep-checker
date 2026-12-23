import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'vite-plus/test'
import { cacheKeys, type BootstrapCache } from './client-cache'
import type { ShowStateSummary } from './types'
import { newShowRow } from './watching'
import {
  canRefreshSilently,
  createWatchingStore,
  type ShowStates,
  type WatchingEvent,
} from './watching-store'
import type { Show } from '@shared/types'

function show(id: string, overrides: Partial<Show> = {}): Show {
  return {
    id,
    title: id,
    provider: 'crunchyroll',
    crunchyrollUrl: `https://www.crunchyroll.com/series/${id}`,
    schedule: {
      mode: 'finite',
      startAt: '2026-10-01T15:00:00.000Z',
      startEpisode: 1,
      episodeCount: 12,
      premiereBatchSize: 1,
    },
    ...overrides,
  }
}

function summary(
  lastEpisodeNumber: string,
  watchedEpisode?: number | null
): ShowStateSummary {
  return {
    lastEpisodeNumber,
    lastEpisodeTitle: '',
    lastNotifiedAt: '',
    ...(watchedEpisode === undefined ? {} : { watchedEpisode }),
  }
}

function loaded(
  shows: Show[],
  showStates: ShowStates,
  extra: Partial<Extract<WatchingEvent, { type: 'loaded' }>> = {}
): WatchingEvent {
  return {
    type: 'loaded',
    shows,
    showStates,
    airingPlanToWatch: [],
    returningShows: [],
    ...extra,
  }
}

const frieren = show('frieren')
const dandadan = show('dandadan')

/** A store with Frieren and Dandadan loaded, Frieren 3 of 5 watched. */
function loadedStore() {
  const store = createWatchingStore()
  store.dispatch(
    loaded([frieren, dandadan], {
      frieren: summary('5', 3),
      dandadan: summary('2'),
    })
  )
  return store
}

function editTitle(store: ReturnType<typeof createWatchingStore>) {
  store.dispatch({
    type: 'rowEdited',
    key: 'show:frieren',
    update: (values) => ({ ...values, title: 'Frieren (edited)' }),
  })
}

const titles = (store: ReturnType<typeof createWatchingStore>) =>
  store.getState().rows.map((row) => row.values.title)

let storage: Map<string, string>
const cachedBootstrap = () =>
  JSON.parse(storage.get(cacheKeys.bootstrap)!) as BootstrapCache

beforeEach(() => {
  storage = new Map()
  ;(globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  }
})

afterEach(() => {
  delete (globalThis as { window?: unknown }).window
})

test('a silent load with unsaved edits keeps the rows but takes the new states', () => {
  const store = loadedStore()
  editTitle(store)

  store.dispatch(
    loaded(
      [show('frieren', { title: 'Frieren from server' }), dandadan],
      {
        frieren: summary('6'),
        dandadan: summary('3'),
      },
      { silent: true }
    )
  )

  assert.deepEqual(titles(store), ['Frieren (edited)', 'dandadan'])
  assert.equal(store.getState().showStates.frieren.lastEpisodeNumber, '6')
  assert.equal(store.getState().showStates.dandadan.lastEpisodeNumber, '3')
})

test('a load keeps known watched counts', () => {
  const store = loadedStore()

  store.dispatch(
    loaded([frieren, dandadan], {
      frieren: summary('6'),
      dandadan: summary('3'),
    })
  )

  assert.equal(store.getState().showStates.frieren.watchedEpisode, 3)
  assert.equal(cachedBootstrap().showStates.frieren.watchedEpisode, 3)
})

test('a silent refresh is refused while a save runs or edits are unsaved', () => {
  const store = loadedStore()
  assert.equal(canRefreshSilently(store.getState()), true)

  store.dispatch({ type: 'saveStarted', key: 'show:frieren' })
  assert.equal(canRefreshSilently(store.getState()), false)
  store.dispatch({ type: 'saveEnded' })

  editTitle(store)
  assert.equal(canRefreshSilently(store.getState()), false)
})

test('a MAL sync with unsaved edits leaves the rows alone', () => {
  const store = loadedStore()
  editTitle(store)

  store.dispatch({
    type: 'malSynced',
    shows: [show('frieren', { title: 'Frieren: MAL title' }), dandadan],
  })

  assert.deepEqual(titles(store), ['Frieren (edited)', 'dandadan'])
})

test('saving a show replaces its row, and a new show gets its ID key', () => {
  const store = loadedStore()
  editTitle(store)
  const draft = newShowRow()
  store.dispatch({ type: 'rowAdded', row: draft })

  store.dispatch({
    type: 'showSaved',
    key: 'show:frieren',
    show: show('frieren', { title: 'Frieren (saved)' }),
    isNew: false,
  })
  store.dispatch({
    type: 'showSaved',
    key: draft.key,
    show: show('kaiju'),
    isNew: true,
  })

  const state = store.getState()
  assert.deepEqual(
    state.rows.map((row) => row.key),
    ['show:frieren', 'show:dandadan', 'show:kaiju']
  )
  assert.deepEqual(state.rows, state.savedRows)
  assert.equal(state.rows[0].values.title, 'Frieren (saved)')
  assert.deepEqual(
    cachedBootstrap().shows.map((item) => item.title),
    ['Frieren (saved)', 'dandadan', 'kaiju']
  )
})

test('a break change takes the server breaks and keeps other unsaved edits', () => {
  const store = loadedStore()
  editTitle(store)
  const withBreak = show('frieren', {
    schedule: { ...frieren.schedule, breaks: [{ afterEpisode: 6, weeks: 1 }] },
  })

  store.dispatch({ type: 'breaksChanged', show: withBreak })

  const state = store.getState()
  const [row] = state.rows
  assert.equal(row.values.title, 'Frieren (edited)')
  assert.deepEqual(row.values.schedule.breaks, [{ afterEpisode: 6, weeks: 1 }])
  assert.equal(state.savedRows?.[0].values.title, 'frieren')
  assert.deepEqual(state.savedRows?.[0].values.schedule.breaks, [
    { afterEpisode: 6, weeks: 1 },
  ])
  assert.deepEqual(cachedBootstrap().shows[0].schedule.breaks, [
    { afterEpisode: 6, weeks: 1 },
  ])
})

test('removing a show drops its row, saved row and state', () => {
  const store = loadedStore()

  store.dispatch({ type: 'showRemoved', showId: 'frieren' })

  const state = store.getState()
  assert.deepEqual(titles(store), ['dandadan'])
  assert.deepEqual(
    state.savedRows?.map((row) => row.values.id),
    ['dandadan']
  )
  assert.equal(state.showStates.frieren, undefined)
})

test('a state patch updates the screen and the stored copy', () => {
  const store = loadedStore()

  store.dispatch({
    type: 'stateSummaryPatched',
    showId: 'frieren',
    update: (current) => (current ? { ...current, watchedEpisode: 4 } : null),
  })

  assert.equal(store.getState().showStates.frieren.watchedEpisode, 4)
  assert.equal(cachedBootstrap().showStates.frieren.watchedEpisode, 4)
})

test('an episode step shows at once and holds off a silent refresh until its save settles', () => {
  const store = loadedStore()

  store.dispatch({
    type: 'episodeStepped',
    showId: 'frieren',
    progress: { watchedEpisode: 4 },
  })

  assert.equal(store.getState().showStates.frieren.watchedEpisode, 4)
  assert.equal(canRefreshSilently(store.getState()), false)
  store.dispatch({ type: 'episodeSaveStarted', showId: 'frieren' })
  assert.equal(canRefreshSilently(store.getState()), false)
  store.dispatch({
    type: 'watchedArrived',
    watchedByShowId: { frieren: 3 },
    malDown: false,
  })
  assert.equal(store.getState().showStates.frieren.watchedEpisode, 4)

  store.dispatch({ type: 'episodeSaveSettled', showId: 'frieren', ok: true })
  assert.equal(canRefreshSilently(store.getState()), true)
})

test('a saved step takes the server value on screen and in the stored copy', () => {
  const store = loadedStore()

  store.dispatch({
    type: 'episodeStepped',
    showId: 'dandadan',
    progress: { lastEpisodeNumber: '3' },
  })
  assert.equal(cachedBootstrap().showStates.dandadan.lastEpisodeNumber, '2')
  store.dispatch({
    type: 'episodeSaveSettled',
    showId: 'dandadan',
    ok: true,
    progress: { lastEpisodeNumber: '3', lastEpisodeTitle: 'Episode 3' },
  })

  const state = store.getState()
  assert.equal(state.episodeSaveStatus.dandadan, 'saved')
  assert.equal(state.showStates.dandadan.lastEpisodeTitle, 'Episode 3')
  assert.equal(
    cachedBootstrap().showStates.dandadan.lastEpisodeTitle,
    'Episode 3'
  )
})

test('a failed save rolls back to the value before the first step and leaves the stored copy', () => {
  const store = loadedStore()

  for (const watchedEpisode of [4, 5]) {
    store.dispatch({
      type: 'episodeStepped',
      showId: 'frieren',
      progress: { watchedEpisode },
    })
  }
  store.dispatch({ type: 'episodeSaveStarted', showId: 'frieren' })
  store.dispatch({ type: 'episodeSaveSettled', showId: 'frieren', ok: false })

  const state = store.getState()
  assert.equal(state.showStates.frieren.watchedEpisode, 3)
  assert.equal(state.episodeSaveStatus.frieren, 'error')
  assert.equal(cachedBootstrap().showStates.frieren.watchedEpisode, 3)
  assert.equal(canRefreshSilently(state), true)
})

test('removing a show clears its episode save', () => {
  const store = loadedStore()
  store.dispatch({
    type: 'episodeStepped',
    showId: 'frieren',
    progress: { watchedEpisode: 4 },
  })

  store.dispatch({ type: 'showRemoved', showId: 'frieren' })

  assert.equal(store.getState().episodeSaveStatus.frieren, undefined)
  assert.equal(canRefreshSilently(store.getState()), true)
})

test('stepping a show with no state starts from the empty summary', () => {
  const store = loadedStore()

  store.dispatch({
    type: 'episodeStepped',
    showId: 'kaiju',
    progress: { watchedEpisode: 1 },
  })

  assert.deepEqual(store.getState().showStates.kaiju, {
    lastEpisodeNumber: '',
    lastEpisodeTitle: '',
    lastNotifiedAt: '',
    watchedEpisode: 1,
  })
})

test("a restored show's MAL count shows before the checker has seen it, and survives a refresh", () => {
  const store = createWatchingStore()
  const refresh = loaded([frieren, dandadan], { dandadan: summary('2') })
  store.dispatch(refresh)
  store.dispatch({
    type: 'watchedArrived',
    watchedByShowId: { frieren: 11, dandadan: null, removed: 4 },
    malDown: false,
  })

  const watched = () => store.getState().showStates.frieren?.watchedEpisode
  assert.equal(watched(), 11)
  assert.equal(cachedBootstrap().showStates?.frieren?.watchedEpisode, 11)
  assert.equal(store.getState().showStates.removed, undefined)

  store.dispatch({ ...refresh, silent: true } as WatchingEvent)
  assert.equal(watched(), 11)
  assert.equal(cachedBootstrap().showStates?.frieren?.watchedEpisode, 11)
})
