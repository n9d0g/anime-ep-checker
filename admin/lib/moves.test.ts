import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'vite-plus/test'
import { installFakeGitHub, type FakeGitHub } from './fake-github'
import {
  finish,
  MalNotUpdatedError,
  MoveNotSavedError,
  planFinish,
  planPutOnHold,
  planRestore,
  planStartWatching,
  putOnHold,
  restore,
  startWatching,
  type StartWatchingInput,
} from './moves'
import type {
  PlanToWatchSnapshotEntry,
  Show,
  ShowsFile,
  ShowState,
  StateFile,
} from '@shared/types'

const NOW = new Date('2026-12-19T12:00:00.000Z')

function show(id: string, malId: number, title = id): Show {
  return {
    id,
    title,
    provider: 'crunchyroll',
    seriesId: 'GSERIES',
    malId,
    schedule: {
      mode: 'ongoing',
      startAt: '2026-10-01T15:00:00.000Z',
      startEpisode: 1,
      episodeCount: null,
      premiereBatchSize: 1,
    },
  }
}

function ptwEntry(malId: number, title: string): PlanToWatchSnapshotEntry {
  return { malId, title } as PlanToWatchSnapshotEntry
}

function files(
  shows: Show[],
  meta: StateFile['meta'] = {}
): { 'shows.json': ShowsFile; 'state.json': StateFile } {
  return { 'shows.json': { shows }, 'state.json': { shows: {}, meta } }
}

const onHold = (...held: Show[]) => ({
  onHold: {
    updatedAt: '2026-12-01T00:00:00.000Z',
    entries: held.map((entry) => ({
      show: entry,
      heldAt: '2026-12-01T00:00:00.000Z',
    })),
  },
})

const planToWatch = (...entries: PlanToWatchSnapshotEntry[]) => ({
  planToWatch: { updatedAt: '2026-12-01T00:00:00.000Z', entries },
  planToWatchAlerts: Object.fromEntries(
    entries.map((entry) => [
      String(entry.malId),
      { alertedAt: '2026-12-01T00:00:00.000Z', reason: 'upcoming' },
    ])
  ) as NonNullable<StateFile['meta']>['planToWatchAlerts'],
})

const frieren = show('frieren', 52991, 'Frieren')
const dandadan = show('dandadan', 57334, 'Dandadan')

const startInput: StartWatchingInput = {
  malId: 59978,
  title: 'Kaiju No. 8',
  provider: 'crunchyroll',
  crunchyrollUrl: 'https://www.crunchyroll.com/series/GKAIJU/kaiju-no-8',
  netflixUrl: '',
  disneyUrl: '',
  schedule: {
    mode: 'ongoing',
    startAt: '2026-10-01T11:00',
    startEpisode: '1',
    episodeCount: '',
    premiereBatchSize: '1',
  } as StartWatchingInput['schedule'],
}

// Plans: the pure file changes behind each move.

test('put on hold moves a show from Watching to On hold, sorted by title', () => {
  const plan = planPutOnHold(
    files([frieren, dandadan], onHold(show('zom', 1, 'Zom 100'))),
    'frieren',
    NOW
  )

  assert.deepEqual(
    plan.files?.['shows.json']?.shows.map((entry) => entry.id),
    ['dandadan']
  )
  assert.deepEqual(
    plan.files?.['state.json']?.meta?.onHold?.entries.map((entry) => [
      entry.show.id,
      entry.heldAt,
    ]),
    [
      ['frieren', NOW.toISOString()],
      ['zom', '2026-12-01T00:00:00.000Z'],
    ]
  )
})

test('a move whose show is already at its destination changes nothing', () => {
  assert.equal(
    planPutOnHold(files([], onHold(frieren)), 'frieren', NOW).files,
    null
  )
  assert.equal(planRestore(files([frieren]), 'frieren', NOW).files, null)
  assert.equal(
    planStartWatching(files([frieren]), {
      ...startInput,
      malId: frieren.malId!,
    }).files,
    null
  )
})

test('a move whose show is on neither list fails', () => {
  assert.throws(() => planPutOnHold(files([]), 'frieren', NOW), /frieren/)
  assert.throws(() => planRestore(files([]), 'frieren', NOW), /frieren/)
  assert.throws(() => planFinish(files([]), 'frieren'), /frieren/)
  assert.throws(
    () => planStartWatching(files([]), startInput),
    /not on Plan to watch/
  )
})

test('restore moves a show from On hold back to Watching', () => {
  const plan = planRestore(files([dandadan], onHold(frieren)), 'frieren', NOW)

  assert.deepEqual(
    plan.files?.['shows.json']?.shows.map((entry) => entry.id),
    ['dandadan', 'frieren']
  )
  assert.deepEqual(plan.files?.['state.json']?.meta?.onHold?.entries, [])
  assert.equal(plan.alreadyWatching, false)
})

test("restore puts back the checker's state from before the hold", () => {
  const checked = {
    lastEpisodeNumber: '11',
    episodeOffset: 48,
    googleCalendarEvents: { '12': { eventId: 'e', startAt: 's' } },
  } as unknown as ShowState
  const start = files([frieren])
  start['state.json'].shows = { frieren: checked }

  const held = planPutOnHold(start, 'frieren', NOW).files!
  const heldFiles = {
    'shows.json': held['shows.json']!,
    'state.json': held['state.json']!,
  }
  const restoredState = (from: typeof heldFiles) =>
    planRestore(from, 'frieren', NOW).files?.['state.json']?.shows.frieren

  // The cleanup run deleted the state and its Calendar events.
  assert.deepEqual(
    restoredState({
      ...heldFiles,
      'state.json': { ...heldFiles['state.json'], shows: {} },
    }),
    { ...checked, googleCalendarEvents: null, restored: true }
  )
  // Restored before the cleanup: the state never left.
  assert.deepEqual(restoredState(heldFiles), { ...checked, restored: true })
})

test('a move into Watching keeps a show already there and still clears its source', () => {
  const watched = { ...frieren, title: 'Frieren (edited)' }
  const restored = planRestore(
    files([watched], onHold({ ...frieren, id: 'frieren-old' })),
    'frieren-old',
    NOW
  )
  assert.equal(restored.alreadyWatching, true)
  assert.deepEqual(restored.files?.['shows.json']?.shows, [watched])
  assert.deepEqual(restored.files?.['state.json']?.meta?.onHold?.entries, [])

  const started = planStartWatching(
    files([watched], planToWatch(ptwEntry(frieren.malId!, 'Frieren'))),
    { ...startInput, malId: frieren.malId! }
  )
  assert.equal(started.alreadyWatching, true)
  assert.deepEqual(started.files?.['shows.json']?.shows, [watched])
  assert.deepEqual(
    started.files?.['state.json']?.meta?.planToWatch?.entries,
    []
  )
})

test('a move into Watching clears the show from every other list', () => {
  const meta = {
    ...onHold(frieren, dandadan),
    ...planToWatch(ptwEntry(frieren.malId!, 'Frieren'), ptwEntry(1, 'Other')),
  }

  const restored = planRestore(files([], meta), 'frieren', NOW)
  const startedMeta = planStartWatching(files([], meta), {
    ...startInput,
    malId: frieren.malId!,
    title: 'Frieren',
  }).files?.['state.json']?.meta

  for (const after of [restored.files?.['state.json']?.meta, startedMeta]) {
    assert.deepEqual(
      after?.onHold?.entries.map((entry) => entry.show.id),
      ['dandadan']
    )
    assert.deepEqual(
      after?.planToWatch?.entries.map((entry) => entry.malId),
      [1]
    )
    assert.deepEqual(Object.keys(after?.planToWatchAlerts ?? {}), ['1'])
  }
})

test('start watching adds a show with an ID not already taken', () => {
  const plan = planStartWatching(
    files(
      [{ ...dandadan, id: 'kaiju-no-8' }],
      planToWatch(ptwEntry(startInput.malId, 'Kaiju No. 8'))
    ),
    startInput
  )

  const added = plan.files?.['shows.json']?.shows.at(-1)
  assert.equal(added?.id, 'kaiju-no-8-59978')
  assert.equal(added?.malId, 59978)
  assert.equal(added?.seriesId, 'GKAIJU')
})

test('finish removes a show from Watching and leaves state to the cleanup run', () => {
  const plan = planFinish(files([frieren, dandadan]), 'frieren')

  assert.deepEqual(
    plan.files?.['shows.json']?.shows.map((entry) => entry.id),
    ['dandadan']
  )
  assert.equal(plan.files?.['state.json'], undefined)
})

// Moves: MAL, the commit and the check dispatch, wired in that order.

const realFetch = globalThis.fetch
let github: FakeGitHub
let mal: { patches: { malId: number; body: string }[]; fail: boolean }
let log: string[]

function installRepo(start: ReturnType<typeof files>) {
  github = installFakeGitHub(start)
  const handleGitHub = github.handle
  process.env.MAL_CLIENT_ID = 'client'
  process.env.MAL_CLIENT_SECRET = 'secret'
  process.env.MAL_REFRESH_TOKEN = 'refresh'
  mal = { patches: [], fail: false }
  log = []

  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit
  ) => {
    const url = new URL(String(input))
    if (url.hostname === 'myanimelist.net') {
      return Response.json({ access_token: 'token', expires_in: 3600 })
    }
    if (url.hostname === 'api.myanimelist.net') {
      if (init?.method === 'PATCH') {
        log.push('mal')
        if (mal.fail) return new Response('busy', { status: 503 })
        mal.patches.push({
          malId: Number(url.pathname.split('/')[3]),
          body: String(init.body),
        })
        return new Response('{}')
      }
      return Response.json({ num_episodes: 12, my_list_status: {} })
    }
    if (init?.method === 'PATCH') log.push('commit')
    if (url.pathname.endsWith('/dispatches')) log.push('dispatch')
    return handleGitHub(input, init)
  }) as typeof fetch
}

beforeEach(() => {
  installRepo(files([frieren, dandadan], onHold(show('zom', 3, 'Zom 100'))))
})

afterEach(() => {
  globalThis.fetch = realFetch
})

test('a move updates MAL, then commits, then dispatches the check', async () => {
  const held = await putOnHold({ showId: 'frieren', now: NOW })

  assert.deepEqual(log, ['mal', 'commit', 'dispatch'])
  assert.equal(held.changed, true)
  assert.deepEqual(mal.patches, [{ malId: 52991, body: 'status=on_hold' }])
  assert.deepEqual(github.dispatches, [{ force: 'false' }])

  log = []
  await restore({ showId: 'zom', now: NOW })
  assert.deepEqual(log, ['mal', 'commit', 'dispatch'])
  assert.deepEqual(github.dispatches.at(-1), { force: 'true' })
})

test('a MAL failure moves nothing', async () => {
  mal.fail = true

  await assert.rejects(
    putOnHold({ showId: 'frieren', now: NOW }),
    (error) =>
      error instanceof MalNotUpdatedError && /nothing moved/.test(error.message)
  )
  assert.deepEqual(github.commitsSinceStart(), [])
  assert.deepEqual(github.dispatches, [])
})

test('a failed save after MAL updates says to try again, and the retry lands', async () => {
  github.failCommitCreate = true

  await assert.rejects(
    finish({ showId: 'frieren', score: 9, now: NOW }),
    (error) =>
      error instanceof MoveNotSavedError && /Try again/.test(error.message)
  )
  assert.equal(mal.patches.length, 1)
  assert.deepEqual(github.commitsSinceStart(), [])

  github.failCommitCreate = false
  await finish({ showId: 'frieren', score: 9, now: NOW })
  assert.deepEqual(
    github.file<ShowsFile>('shows.json').shows.map((entry) => entry.id),
    ['dandadan']
  )
})

test('repeating a move makes no MAL call, commit or dispatch', async () => {
  await putOnHold({ showId: 'frieren', now: NOW })
  log = []

  const again = await putOnHold({ showId: 'frieren', now: NOW })

  assert.equal(again.changed, false)
  assert.deepEqual(log, [])
})

test('a move checks the repo before it touches MAL', async () => {
  await assert.rejects(putOnHold({ showId: 'missing', now: NOW }), /missing/)
  assert.deepEqual(log, [])
})

test('finish takes the MAL ID from the repo and sends the score', async () => {
  await finish({ showId: 'frieren', score: 9, now: NOW })

  assert.equal(mal.patches[0].malId, 52991)
  assert.match(mal.patches[0].body, /status=completed&score=9/)
})

test('a move keeps a concurrent commit by another writer', async () => {
  github.beforeRefUpdate = () =>
    github.pushConcurrent('shows.json', (content: ShowsFile) => ({
      shows: [...content.shows, show('kaiju', 59978)],
    }))

  await putOnHold({ showId: 'frieren', now: NOW })

  assert.deepEqual(
    github.file<ShowsFile>('shows.json').shows.map((entry) => entry.id),
    ['dandadan', 'kaiju']
  )
  assert.deepEqual(
    github
      .file<StateFile>('state.json')
      .meta?.onHold?.entries.map((entry) => entry.show.id),
    ['frieren', 'zom']
  )
})

test('start watching marks the show watching on MAL and adds it', async () => {
  installRepo(files([], planToWatch(ptwEntry(startInput.malId, 'Kaiju No. 8'))))

  const started = await startWatching(startInput)

  assert.equal(started.show.id, 'kaiju-no-8')
  assert.deepEqual(mal.patches, [{ malId: 59978, body: 'status=watching' }])
  assert.deepEqual(log, ['mal', 'commit', 'dispatch'])
})
