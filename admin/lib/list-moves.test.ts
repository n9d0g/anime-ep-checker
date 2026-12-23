import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'vite-plus/test'
import { cacheKeys, type BootstrapCache } from './client-cache'
import { finish, putOnHold, restore, startWatching } from './list-moves'
import { searchIndex } from './search-index-store'
import type { ShowFormValues, WatchedList } from './types'
import type {
  OnHoldSnapshot,
  PlanToWatchSnapshot,
  PlanToWatchSnapshotEntry,
  Show,
} from '@shared/types'

const schedule = {
  mode: 'ongoing' as const,
  startAt: '2026-10-01T15:00:00.000Z',
  startEpisode: 1,
  episodeCount: 12,
  premiereBatchSize: 1,
}

function show(id: string, title: string, malId: number): Show {
  return { id, title, malId, provider: 'crunchyroll', schedule }
}

const frieren = show('frieren', 'Frieren', 52991)
const dandadan = show('dandadan', 'Dandadan', 57334)
const apothecary = show('apothecary', 'Apothecary Diaries', 54492)
const kaijuEntry = {
  malId: 59978,
  title: 'Kaiju No. 8',
} as PlanToWatchSnapshotEntry
const kaiju = show('kaiju-no-8-59978', 'Kaiju No. 8', 59978)

/** Every stored list, before the move. */
function seedCaches() {
  const bootstrap: BootstrapCache = {
    shows: [frieren, apothecary],
    showStates: {
      frieren: {
        lastEpisodeNumber: '3',
        lastEpisodeTitle: '',
        lastNotifiedAt: '',
      },
    },
    airingPlanToWatch: [kaijuEntry],
    returningShows: [
      {
        entry: { show: dandadan, heldAt: '2026-09-01T00:00:00.000Z' },
        announcement: {
          returnsOn: '2027-01-08',
          returnsIn: null,
          episode: 13,
          sourceUrl: null,
          announcedAt: '2026-12-01T00:00:00.000Z',
        },
      },
    ],
  }
  const ptw: PlanToWatchSnapshot = {
    updatedAt: '2026-12-01T00:00:00.000Z',
    entries: [
      kaijuEntry,
      { malId: 1, title: 'Other' } as PlanToWatchSnapshotEntry,
    ],
  }
  const onHold: OnHoldSnapshot = {
    updatedAt: '2026-12-01T00:00:00.000Z',
    entries: [{ show: dandadan, heldAt: '2026-09-01T00:00:00.000Z' }],
  }
  const watched: WatchedList = { fetchedAt: '2026-12-01', entries: [] }
  store.set(cacheKeys.bootstrap, JSON.stringify(bootstrap))
  store.set(cacheKeys.ptw, JSON.stringify(ptw))
  store.set(cacheKeys.onHold, JSON.stringify(onHold))
  store.set(cacheKeys.watched, JSON.stringify(watched))
}

function cached<T>(key: string): T {
  return JSON.parse(store.get(key)!) as T
}

const watchingIds = () =>
  cached<BootstrapCache>(cacheKeys.bootstrap).shows.map((item) => item.id)
const onHoldIds = () =>
  cached<OnHoldSnapshot>(cacheKeys.onHold).entries.map((entry) => entry.show.id)
const ptwIds = () =>
  cached<PlanToWatchSnapshot>(cacheKeys.ptw).entries.map((entry) => entry.malId)

let store: Map<string, string>
let searchFetches: number
let responses: Record<string, unknown>
const realFetch = globalThis.fetch

beforeEach(async () => {
  store = new Map()
  ;(globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    },
  }
  searchFetches = 0
  responses = {}
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : String(input)
    if (url === '/api/search-index') {
      searchFetches += 1
      return Response.json({ items: [] })
    }
    if (url in responses) return Response.json(responses[url])
    return Response.json({ error: `unexpected ${url}` }, { status: 500 })
  }) as typeof fetch
  seedCaches()
  searchIndex.invalidate()
  await searchIndex.load()
})

afterEach(() => {
  globalThis.fetch = realFetch
  delete (globalThis as { window?: unknown }).window
})

async function assertSearchInvalidated() {
  await searchIndex.load()
  assert.equal(searchFetches, 2, 'search refetches after the move')
}

test('start watching takes the show off Plan to watch and the inbox, onto Watching', async () => {
  responses['/api/ptw/watch'] = { ok: true, show: kaiju, changed: true }

  const outcome = await startWatching(kaijuEntry, {} as ShowFormValues)

  assert.match(outcome.message, /check couldn't start/)
  assert.deepEqual(ptwIds(), [1])
  assert.deepEqual(
    cached<BootstrapCache>(cacheKeys.bootstrap).airingPlanToWatch,
    []
  )
  assert.deepEqual(watchingIds(), ['frieren', 'apothecary', 'kaiju-no-8-59978'])
  assert.deepEqual(onHoldIds(), ['dandadan'])
  await assertSearchInvalidated()
})

test('restore takes the show off On hold and the inbox, onto Watching', async () => {
  responses['/api/on-hold'] = {
    ok: true,
    show: dandadan,
    changed: true,
    workflowTriggered: true,
  }

  const outcome = await restore('dandadan')

  assert.equal(
    outcome.message,
    'Moved to watching. The dashboard will refresh shortly.'
  )
  assert.deepEqual(onHoldIds(), [])
  assert.deepEqual(
    cached<BootstrapCache>(cacheKeys.bootstrap).returningShows,
    []
  )
  assert.deepEqual(watchingIds(), ['frieren', 'apothecary', 'dandadan'])
  assert.deepEqual(ptwIds(), [59978, 1])
  await assertSearchInvalidated()
})

test('put on hold takes the show off Watching, onto On hold in title order', async () => {
  responses['/api/mal/on-hold'] = {
    ok: true,
    show: frieren,
    changed: true,
    cleanupTriggered: false,
  }

  const outcome = await putOnHold('frieren')

  assert.match(outcome.message, /^On hold on MAL\. .*cleanup couldn't start/)
  assert.deepEqual(watchingIds(), ['apothecary'])
  assert.equal(
    cached<BootstrapCache>(cacheKeys.bootstrap).showStates.frieren,
    undefined
  )
  assert.deepEqual(onHoldIds(), ['dandadan', 'frieren'])
  await assertSearchInvalidated()
})

test('finish takes the show off Watching, onto Watched with its score', async () => {
  responses['/api/mal/complete'] = {
    ok: true,
    show: frieren,
    changed: true,
    cleanupTriggered: true,
  }

  const outcome = await finish('frieren', 9)

  assert.equal(
    outcome.message,
    'Marked completed on MAL. Discord and calendar cleanup will run shortly.'
  )
  assert.deepEqual(watchingIds(), ['apothecary'])
  const [entry] = cached<WatchedList>(cacheKeys.watched).entries
  assert.equal(entry.malId, 52991)
  assert.equal(entry.title, 'Frieren')
  assert.equal(entry.score, 9)
  assert.equal(entry.numEpisodes, 12)
  assert.match(entry.finishedAt ?? '', /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual(onHoldIds(), ['dandadan'])
  await assertSearchInvalidated()
})

test('a failed move changes no stored list and keeps search', async () => {
  const before = new Map(store)

  await assert.rejects(putOnHold('frieren'), /unexpected/)

  assert.deepEqual(store, before)
  await searchIndex.load()
  assert.equal(searchFetches, 1)
})
