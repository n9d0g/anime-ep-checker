import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import { createAlertRecorder } from './alerts.ts'
import { DisneyAuthError } from './disney.ts'
import { fakeProviders, type FakeLatestEpisode } from './fake-providers.ts'
import { NetflixAuthError } from './netflix.ts'
import { createProviderLookup } from './provider-lookup.ts'
import type { EpisodeSnapshot } from './types.ts'
import type { Show, StateFile } from '../shared/types.ts'

const NOW = new Date('2026-09-15T16:00:00.000Z')
const DROPPED = new Date('2026-09-15T15:00:00.000Z')
const SCHEDULE = {
  mode: 'ongoing' as const,
  startAt: '2026-09-01T15:00:00.000Z',
  startEpisode: 1,
  episodeCount: null,
  premiereBatchSize: 1,
}

function netflixShow(id: string): Show {
  return {
    id,
    title: id,
    provider: 'netflix',
    netflixId: `nf-${id}`,
    schedule: SCHEDULE,
  }
}

function disneyShow(id: string, malId?: number): Show {
  return {
    id,
    title: id,
    provider: 'disney',
    disneyId: `dp-${id}`,
    ...(malId ? { malId } : {}),
    schedule: SCHEDULE,
  }
}

function crunchyrollShow(id: string): Show {
  return {
    id,
    title: id,
    provider: 'crunchyroll',
    seriesId: `cr-${id}`,
    schedule: SCHEDULE,
  }
}

function snapshot(show: Show, episode: number): EpisodeSnapshot {
  return {
    provider: show.provider,
    seriesId: show.id,
    seriesTitle: show.title,
    seasonId: 's1',
    seasonTitle: 'Season 1',
    episode: { id: `ep-${episode}`, episode: String(episode) },
    watchUrl: '',
  }
}

/** A run's lookup over fake providers, with AniList saying episode 3 aired. */
function lookupFor(
  shows: Show[],
  latest: FakeLatestEpisode,
  state: StateFile = { shows: {} }
) {
  const alerts = createAlertRecorder()
  const reasons: string[] = []
  const aniListAsked: number[] = []
  const providers = fakeProviders(shows, latest)
  const lookup = createProviderLookup({
    alerts,
    state,
    now: NOW,
    noteStateChange: (reason) => reasons.push(reason),
    providers,
    latestAiredEpisode: async (malId) => {
      aniListAsked.push(malId)
      return { episodeNumber: 3, seriesTitle: 'From AniList' }
    },
  })
  return { lookup, alerts, reasons, state, providers, aniListAsked }
}

test('a login failure alerts once and later shows on that provider skip it', async () => {
  const shows = [
    netflixShow('sakamoto'),
    netflixShow('dandadan'),
    crunchyrollShow('frieren'),
  ]
  const run = lookupFor(shows, async (show) => {
    if (show.provider === 'netflix') throw new NetflixAuthError('expired')
    return snapshot(show, 3)
  })

  const results = []
  for (const show of shows) {
    results.push(await run.lookup.lookUpEpisode(show, DROPPED))
  }

  assert.deepEqual(
    results.map((result) => result?.episode.episode ?? null),
    [null, null, '3']
  )
  assert.deepEqual(run.providers.calls, ['sakamoto', 'frieren'])
  assert.deepEqual(
    run.alerts.sent.map(
      (alert) => alert.kind === 'provider-login' && alert.provider
    ),
    ['netflix']
  )
  assert.equal(run.state.meta?.netflixCookieAlertSentAt, NOW.toISOString())
  assert.deepEqual(run.reasons, ['Netflix cookie alert flag set'])
})

test('no login alert while the last one is still flagged', async () => {
  const show = netflixShow('sakamoto')
  const run = lookupFor(
    [show],
    async () => {
      throw new NetflixAuthError('expired')
    },
    {
      shows: {},
      meta: { netflixCookieAlertSentAt: '2026-09-01T00:00:00.000Z' },
    }
  )

  await run.lookup.lookUpEpisode(show, DROPPED)

  assert.deepEqual(run.alerts.sent, [])
  assert.deepEqual(run.reasons, [])
})

test('the login flag clears when the provider answers again', async () => {
  const show = netflixShow('sakamoto')
  const run = lookupFor([show], async () => snapshot(show, 3), {
    shows: {},
    meta: { netflixCookieAlertSentAt: '2026-09-01T00:00:00.000Z' },
  })

  await run.lookup.lookUpEpisode(show, DROPPED)

  assert.equal(run.state.meta?.netflixCookieAlertSentAt, null)
  assert.deepEqual(run.reasons, [
    'cleared Netflix auth alert flag for sakamoto',
  ])
})

test('after a Disney+ login failure every Disney+ show falls back to AniList', async () => {
  const shows = [disneyShow('daredevil', 101), disneyShow('bleach', 202)]
  const run = lookupFor(shows, async () => {
    throw new DisneyAuthError('expired')
  })

  const first = await run.lookup.lookUpEpisode(shows[0], DROPPED)
  const second = await run.lookup.lookUpEpisode(shows[1], DROPPED)

  assert.deepEqual(run.providers.calls, ['daredevil'])
  assert.deepEqual(run.aniListAsked, [101, 202])
  assert.equal(first?.episode.id, 'anilist-101-3')
  assert.equal(first?.seasonNumbered, true)
  assert.equal(second?.episode.id, 'anilist-202-3')
  assert.equal(run.alerts.sent.length, 1)
})

test('a provider with no episodes falls back to AniList only where it has that fallback', async () => {
  const daredevil = disneyShow('daredevil', 101)
  const frieren = { ...crunchyrollShow('frieren'), malId: 52991 }
  const run = lookupFor([daredevil, frieren], async () => null)

  assert.equal(
    (await run.lookup.lookUpEpisode(daredevil, DROPPED))?.episode.episode,
    3
  )
  assert.equal(await run.lookup.lookUpEpisode(frieren, DROPPED), null)
  assert.deepEqual(run.aniListAsked, [101])
})

test('no AniList fallback before the drop or without a MAL ID', async () => {
  const withMal = disneyShow('daredevil', 101)
  const withoutMal = disneyShow('bleach')
  const run = lookupFor([withMal, withoutMal], async () => null)

  assert.equal(
    await run.lookup.lookUpEpisode(
      withMal,
      new Date('2026-09-15T17:00:00.000Z')
    ),
    null
  )
  assert.equal(await run.lookup.lookUpEpisode(withoutMal, DROPPED), null)
  assert.deepEqual(run.aniListAsked, [])
})

test('a provider error that is not a login failure fails the show', async () => {
  const show = crunchyrollShow('frieren')
  const run = lookupFor([show], async () => {
    throw new Error('Crunchyroll 503')
  })

  await assert.rejects(
    run.lookup.lookUpEpisode(show, DROPPED),
    /Crunchyroll 503/
  )
  assert.deepEqual(run.alerts.sent, [])
})
