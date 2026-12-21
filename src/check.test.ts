import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test, vi } from 'vite-plus/test'
import { createAlertRecorder, type Alert } from './alerts.ts'
import { checkShows, type CheckOptions } from './check.ts'
import { JOBS } from './jobs.ts'
import { resetDisneyAuthForRun } from './disney.ts'
import { NetflixAuthError } from './netflix.ts'
import type { EpisodeSnapshot } from './types.ts'
import type { Show, ShowState, StateFile } from '../shared/types.ts'

const ANILIST_URL = 'https://graphql.anilist.co'

/** The run's alerts, one line each: "drop frieren ep 3 — "Episode 3"". */
let alerts: string[]
/** AniList airing schedule served by the stubbed fetch. */
let anilistNodes: Array<{ episode: number; airingAt: number }>
const realFetch = globalThis.fetch

beforeEach(() => {
  alerts = []
  anilistNodes = []
  process.env.NODE_ENV = 'test'
  delete process.env.DISNEY_REFRESH_TOKEN
  resetDisneyAuthForRun()
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url === ANILIST_URL) {
      return Response.json({
        data: {
          Media: {
            title: { romaji: 'AniList Title' },
            airingSchedule: { nodes: anilistNodes },
          },
        },
      })
    }
    if (url.endsWith('/token')) {
      return Response.json({ access_token: 'access', expires_in: 3600 })
    }
    if (url.includes('/explore/')) {
      return Response.json({ data: { page: { containers: [] } } })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  vi.useRealTimers()
})

/** Freezes `new Date()` for the run (timers stay real). */
function freezeNow(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) })
}

function makeShow(id: string): Show {
  return {
    id,
    title: id,
    provider: 'crunchyroll',
    seriesId: `series-${id}`,
    crunchyrollUrl: `https://www.crunchyroll.com/series/series-${id}`,
    schedule: {
      mode: 'ongoing',
      startAt: '2026-09-01T15:00:00.000Z',
      startEpisode: 1,
      episodeCount: null,
      premiereBatchSize: 1,
    },
  }
}

function showState(episode: number): ShowState {
  return {
    lastEpisodeId: `ep-${episode}`,
    lastEpisodeNumber: String(episode),
    lastEpisodeTitle: `Episode ${episode}`,
    lastNotifiedAt: '2026-10-15T15:00:00.000Z',
    seasonId: 'season-1',
    seasonTitle: 'Season 1',
    episodeOffset: 0,
  }
}

function snapshot(show: Show, episode: number): EpisodeSnapshot {
  return {
    provider: 'crunchyroll',
    seriesId: show.seriesId!,
    seriesTitle: show.title,
    seasonId: 'season-1',
    seasonTitle: 'Season 1',
    episode: {
      id: `ep-${episode}`,
      episode: String(episode),
      title: `Episode ${episode}`,
    },
    watchUrl: `https://www.crunchyroll.com/watch/ep-${episode}`,
  }
}

function alertLine(alert: Alert): string {
  switch (alert.kind) {
    case 'drop': {
      const title = alert.latestSnapshot.episode.title
      const line = `drop ${alert.show.id} ep ${alert.episodeNumber}`
      return title ? `${line} — "${title}"` : line
    }
    case 'still-waiting':
      return `still-waiting ${alert.show.id} ep ${alert.episodeNumber}`
    case 'provider-login':
      return `provider-login ${alert.provider}`
    default:
      return alert.kind
  }
}

async function setup(shows: Show[], state: StateFile) {
  const dir = await mkdtemp(join(tmpdir(), 'check-test-'))
  const showsPath = join(dir, 'shows.json')
  const statePath = join(dir, 'state.json')
  await writeFile(showsPath, JSON.stringify({ shows }))
  await writeFile(statePath, JSON.stringify(state))

  const run = async (options: Partial<CheckOptions> = {}) => {
    const recorder = createAlertRecorder()
    try {
      return await checkShows({
        showsPath,
        statePath,
        alerts: recorder,
        calendar: {},
        force: true,
        // Covered by announced-breaks.test.ts.
        jobs: JOBS.filter((job) => job.name !== 'Announced breaks'),
        ...options,
      })
    } finally {
      alerts.push(...recorder.sent.map(alertLine))
    }
  }
  const savedState = async () =>
    JSON.parse(await readFile(statePath, 'utf8')) as StateFile

  return { run, savedState }
}

test('alerts each show with a new episode and records it in state', async () => {
  const frieren = makeShow('frieren')
  const dandadan = makeShow('dandadan')
  const { run, savedState } = await setup([frieren, dandadan], {
    shows: { frieren: showState(2), dandadan: showState(5) },
  })

  await run({
    fetchEpisode: async (show) =>
      show.id === 'frieren' ? snapshot(frieren, 3) : snapshot(dandadan, 6),
  })

  assert.deepEqual(alerts, [
    'drop frieren ep 3 — "Episode 3"',
    'drop dandadan ep 6 — "Episode 6"',
  ])
  const state = await savedState()
  assert.equal(state.shows.frieren.lastEpisodeNumber, '3')
  assert.equal(state.shows.dandadan.lastEpisodeNumber, '6')
})

test('keeps checking other shows when one provider call throws', async () => {
  const frieren = makeShow('frieren')
  const dandadan = makeShow('dandadan')
  const { run, savedState } = await setup([frieren, dandadan], {
    shows: { frieren: showState(2), dandadan: showState(5) },
  })
  const fetchEpisode = async (show: Show) => {
    if (show.id === 'frieren') throw new Error('Crunchyroll 503')
    return snapshot(dandadan, 6)
  }

  const result = await run({ fetchEpisode })

  assert.deepEqual(result.failedShows, ['frieren'])
  assert.deepEqual(alerts, ['drop dandadan ep 6 — "Episode 6"'])
  const state = await savedState()
  assert.equal(state.shows.frieren.lastEpisodeNumber, '2')
  assert.equal(state.shows.dandadan.lastEpisodeNumber, '6')

  alerts = []
  await run({ fetchEpisode })
  const episodeAlerts = alerts.filter((alert) => alert.startsWith('drop'))
  assert.deepEqual(episodeAlerts, [])
})

test('an alert that fails to send leaves the episode unrecorded, so the next run retries it', async () => {
  const frieren = makeShow('frieren')
  const { run, savedState } = await setup([frieren], {
    shows: { frieren: showState(2) },
  })

  const result = await run({
    alerts: {
      send: async () => {
        throw new Error('Discord 503')
      },
    },
    fetchEpisode: async () => snapshot(frieren, 3),
  })

  assert.deepEqual(result.failedShows, ['frieren'])
  assert.equal(result.state.shows.frieren.lastEpisodeNumber, '2')
  assert.equal((await savedState()).shows.frieren.lastEpisodeNumber, '2')
})

test('records the episode when clearing its calendar entry fails', async () => {
  const frieren = makeShow('frieren')
  const { run, savedState } = await setup([frieren], {
    shows: {
      frieren: {
        ...showState(2),
        googleCalendarEvents: {
          '3': { eventId: 'event-3', startAt: '2026-09-15T15:00:00.000Z' },
        },
      },
    },
  })

  const result = await run({
    calendar: { serviceAccountJson: 'not json', calendarId: 'calendar' },
    fetchEpisode: async () => snapshot(frieren, 3),
  })

  assert.deepEqual(result.failedShows, [])
  assert.deepEqual(alerts, ['drop frieren ep 3 — "Episode 3"'])
  assert.equal((await savedState()).shows.frieren.lastEpisodeNumber, '3')
})

// ---------------------------------------------------------------------------
// Wiring only: the per-show rules are pure cases in show-decision.test.ts.
// ---------------------------------------------------------------------------

/** Episode 3 of makeShow's schedule is expected at this time. */
const EP3_EXPECTED_AT = '2026-09-15T15:00:00.000Z'

function fetchCounter(
  fetchEpisode: (show: Show) => Promise<EpisodeSnapshot | null>
) {
  const fetched: string[] = []
  return {
    fetched,
    fetchEpisode: async (show: Show) => {
      fetched.push(show.id)
      return fetchEpisode(show)
    },
  }
}

test('a late episode gets one still-waiting alert', async () => {
  const frieren = makeShow('frieren')
  const { run, savedState } = await setup([frieren], {
    shows: { frieren: showState(2) },
  })
  const fetchEpisode = async () => snapshot(frieren, 2)

  await run({ fetchEpisode })

  assert.deepEqual(alerts, ['still-waiting frieren ep 3'])
  const saved = (await savedState()).shows.frieren
  assert.deepEqual(saved, {
    ...showState(2),
    waitingNotifiedForEpisode: 3,
    lastSnapshotEpisode: 2,
  })

  alerts = []
  const second = await run({ fetchEpisode })
  assert.deepEqual(alerts, [])
  assert.equal(second.stateChanged, false)
})

test('a dry run records in memory, writes no state and sends no App badge push', async () => {
  const frieren = makeShow('frieren')
  const dandadan = makeShow('dandadan')
  const initial: StateFile = { shows: { frieren: showState(2) } }
  const { run, savedState } = await setup([frieren, dandadan], initial)
  const pushes: string[] = []
  const fetchStub = globalThis.fetch
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit
  ) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.startsWith('https://admin.test/')) {
      pushes.push(url)
      return Response.json({ ok: true })
    }
    return fetchStub(input, init)
  }) as typeof fetch

  const result = await run({
    dryRun: true,
    appBadge: { url: 'https://admin.test/api/push/drop', secret: 'secret' },
    fetchEpisode: async (show) =>
      show.id === 'frieren'
        ? snapshot(frieren, 3)
        : {
            ...snapshot(dandadan, 12),
            episode: {
              ...snapshot(dandadan, 12).episode,
              availableAt: '2026-06-01T15:00:00.000Z',
            },
          },
  })

  assert.deepEqual(alerts, ['drop frieren ep 3 — "Episode 3"'])
  assert.equal(result.stateChanged, true)
  assert.equal(result.state.shows.frieren.lastEpisodeNumber, '3')
  // Every path records in memory on a dry run, the previous-season baseline too.
  assert.equal(result.state.shows.dandadan.lastEpisodeId, 'previous-season')
  assert.deepEqual(await savedState(), initial)
  assert.deepEqual(pushes, [])
})

test('outside the drop window a show is not looked up unless forced', async () => {
  // A day before episode 3's expected drop.
  freezeNow('2026-09-14T15:00:00.000Z')
  const frieren = makeShow('frieren')
  const { run } = await setup([frieren], { shows: { frieren: showState(2) } })
  const counter = fetchCounter(async () => snapshot(frieren, 2))

  await run({ force: false, fetchEpisode: counter.fetchEpisode })
  assert.deepEqual(counter.fetched, [])

  await run({ force: true, fetchEpisode: counter.fetchEpisode })
  assert.deepEqual(counter.fetched, ['frieren'])
})

test('an AniList failure keeps the saved airing schedule', async () => {
  const saved = {
    fetchedAt: '2026-09-01T00:00:00.000Z',
    episodes: { '1': '2026-09-01T14:00:00.000Z' },
  }
  const frieren = { ...makeShow('frieren'), malId: 52991 }
  const { run, savedState } = await setup([frieren], {
    shows: { frieren: { ...showState(2), airingSchedule: saved } },
  })
  const fetchStub = globalThis.fetch
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit
  ) =>
    String(input) === ANILIST_URL
      ? new Response('busy', { status: 500 })
      : fetchStub(input, init)) as typeof fetch

  const result = await run({ fetchEpisode: async () => snapshot(frieren, 3) })

  assert.deepEqual(result.failedShows, [])
  assert.deepEqual(alerts, ['drop frieren ep 3 — "Episode 3"'])
  assert.deepEqual((await savedState()).shows.frieren.airingSchedule, saved)
})

function makeNetflixShow(id: string): Show {
  return {
    ...makeShow(id),
    provider: 'netflix',
    seriesId: undefined,
    crunchyrollUrl: undefined,
    netflixId: `${id}-netflix`,
  }
}

function makeDisneyShow(id: string, malId: number): Show {
  return {
    ...makeShow(id),
    provider: 'disney',
    seriesId: undefined,
    crunchyrollUrl: undefined,
    disneyId: '11111111-1111-1111-1111-111111111111',
    malId,
  }
}

test('a Netflix login failure alerts once and skips the other Netflix shows', async () => {
  const sakamoto = makeNetflixShow('sakamoto')
  const dandadan = makeNetflixShow('dandadan')
  const frieren = makeShow('frieren')
  const { run, savedState } = await setup([sakamoto, dandadan, frieren], {
    shows: {
      sakamoto: showState(2),
      dandadan: showState(2),
      frieren: showState(2),
    },
  })
  const failing = fetchCounter(async (show) => {
    if (show.provider === 'netflix') throw new NetflixAuthError('expired')
    return snapshot(show, 3)
  })

  const first = await run({
    fetchEpisode: failing.fetchEpisode,
  })

  assert.deepEqual(first.failedShows, [])
  assert.deepEqual(failing.fetched, ['sakamoto', 'frieren'])
  assert.deepEqual(alerts, [
    'provider-login netflix',
    'drop frieren ep 3 — "Episode 3"',
  ])
  const flaggedAt = (await savedState()).meta?.netflixCookieAlertSentAt
  assert.ok(flaggedAt)
  assert.equal((await savedState()).shows.sakamoto.lastEpisodeNumber, '2')

  alerts = []
  await run({ fetchEpisode: failing.fetchEpisode })
  assert.deepEqual(alerts, ['still-waiting frieren ep 4'])
  assert.equal((await savedState()).meta?.netflixCookieAlertSentAt, flaggedAt)

  alerts = []
  await run({
    fetchEpisode: async (show) => snapshot(show, 3),
  })
  assert.deepEqual(alerts, [
    'drop sakamoto ep 3 — "Episode 3"',
    'drop dandadan ep 3 — "Episode 3"',
  ])
  assert.equal((await savedState()).meta?.netflixCookieAlertSentAt, null)
})

test('a Disney+ login failure falls back to AniList and alerts once', async () => {
  const daredevil = makeDisneyShow('daredevil', 101)
  const bleach = makeDisneyShow('bleach', 202)
  const { run, savedState } = await setup([daredevil, bleach], {
    shows: { daredevil: showState(2), bleach: showState(5) },
  })
  anilistNodes = [{ episode: 3, airingAt: Date.parse(EP3_EXPECTED_AT) / 1000 }]

  const first = await run()

  assert.deepEqual(first.failedShows, [])
  assert.deepEqual(alerts, [
    'provider-login disney',
    'drop daredevil ep 3',
    // AniList's episode 3 is behind bleach's episode 5.
    'still-waiting bleach ep 6',
  ])
  const state = await savedState()
  assert.ok(state.meta?.disneyCookieAlertSentAt)
  assert.equal(state.shows.daredevil.lastEpisodeNumber, '3')
  assert.equal(state.shows.daredevil.lastEpisodeId, 'anilist-101-3')
  assert.equal(state.shows.bleach.lastEpisodeNumber, '5')

  // Disney+ answers again: the flag clears and AniList still fills the gap.
  alerts = []
  anilistNodes = [
    { episode: 4, airingAt: Date.parse(EP3_EXPECTED_AT) / 1000 + 604_800 },
  ]
  process.env.DISNEY_REFRESH_TOKEN = 'refresh-1'
  resetDisneyAuthForRun()
  await run()

  assert.deepEqual(alerts, ['drop daredevil ep 4'])
  assert.equal((await savedState()).meta?.disneyCookieAlertSentAt, null)
})
