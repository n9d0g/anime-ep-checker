import assert from 'node:assert/strict'
import { onTestFinished, test, vi } from 'vite-plus/test'
import { syncPlatforms } from './platforms.ts'
import type { PlatformsFile, ShowPlatforms } from '../shared/platforms.ts'
import type { StateFile } from '../shared/types.ts'

const NOW = new Date('2026-12-30T12:00:00.000Z')
const daysAgo = (days: number) =>
  new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString()

interface FakeSources {
  /** MAL IDs on Plan to watch; the Watched list is empty. */
  listed: number[]
  animeList?: unknown[]
  /** TMDB path (after /3) -> services with the show on subscription in Canada. */
  tmdb?: Record<string, string[] | { status: number }>
  /** MAL ID -> AniList's external links. */
  links?: Record<number, Array<Record<string, unknown>>>
  aniListStatus?: number
}

/** Fakes MAL, anime-lists, TMDB and AniList; returns the URLs asked for. */
function fakeSources({
  listed,
  animeList = [],
  tmdb = {},
  links = {},
  aniListStatus = 200,
}: FakeSources): string[] {
  for (const name of ['CLIENT_ID', 'CLIENT_SECRET', 'REFRESH_TOKEN']) {
    vi.stubEnv(`MAL_${name}`, 'x')
  }
  const urls: string[] = []
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((async (
    input: string
  ) => {
    const url = String(input)
    urls.push(url)
    if (url.includes('oauth2/token')) {
      return Response.json({ access_token: 'token' })
    }
    if (url.includes('/users/@me/animelist')) {
      const ids = url.includes('plan_to_watch') ? listed : []
      return Response.json({
        data: ids.map((id) => ({ node: { id, title: `Anime ${id}` } })),
      })
    }
    if (url.includes('anime-lists')) return Response.json(animeList)
    if (url.includes('anilist.co')) {
      const media = Object.entries(links).map(([id, externalLinks]) => ({
        idMal: Number(id),
        externalLinks,
      }))
      return Response.json(
        { data: { Page: { media } } },
        { status: aniListStatus }
      )
    }
    const path = url.replace('https://api.themoviedb.org/3', '')
    const answer = tmdb[path.replace('/watch/providers', '')]
    if (!answer) return new Response('', { status: 404 })
    if (!Array.isArray(answer)) return new Response('', answer)
    return Response.json({
      results: {
        CA: { flatrate: answer.map((provider_name) => ({ provider_name })) },
        US: { flatrate: [{ provider_name: 'HiDive' }] },
      },
    })
  }) as typeof fetch)
  onTestFinished(() => {
    spy.mockRestore()
    vi.unstubAllEnvs()
  })
  return urls
}

async function sync(
  shows: PlatformsFile['shows'] = {},
  token: string | undefined = 'tmdb'
) {
  const platforms: PlatformsFile = { shows }
  const state: StateFile = { shows: {} }
  await syncPlatforms({ shows: [], state, platforms, now: NOW, token })
  return { shows: platforms.shows, state }
}

const names = (entry: ShowPlatforms | undefined) =>
  entry?.platforms.map((item) => item.platform)

const tv = (malId: number, id: number, season?: number) => ({
  mal_id: malId,
  themoviedb_id: { tv: id },
  ...(season === undefined ? {} : { season: { tmdb: season } }),
})
const link = (site: string, url: string, extra = {}) => ({
  site,
  url,
  type: 'STREAMING',
  ...extra,
})

test("TMDB's Canadian subscriptions decide the platforms and AniList gives the links", async () => {
  fakeSources({
    listed: [1],
    animeList: [tv(1, 10, 1)],
    tmdb: {
      '/tv/10/season/1': [
        'Amazon Prime Video with Ads',
        'Crunchyroll Amazon Channel',
        'Crunchyroll',
        'Rakuten Viki',
      ],
    },
    links: {
      1: [
        link('Netflix', 'https://www.netflix.com/title/1'),
        link('Crunchyroll', 'http://www.crunchyroll.com/dub', { notes: 'Dub' }),
        link('Crunchyroll', 'http://www.crunchyroll.com/show'),
        // The US store: no use in Canada.
        link('Amazon Prime Video', 'https://www.amazon.com/dp/B0'),
      ],
    },
  })
  assert.deepEqual((await sync()).shows, {
    1: {
      platforms: [
        { platform: 'crunchyroll', url: 'https://www.crunchyroll.com/show' },
        { platform: 'prime', url: null },
      ],
      tmdbUrl: 'https://www.themoviedb.org/tv/10/watch?locale=CA',
      checkedAt: NOW.toISOString(),
    },
  })
})

test("a season TMDB lacks or has nothing for uses the whole series' platforms", async () => {
  fakeSources({
    listed: [1, 2, 3],
    animeList: [tv(1, 10, 1), tv(2, 10, 2), tv(3, 10, 3)],
    tmdb: {
      '/tv/10': ['Netflix', 'Disney Plus'],
      '/tv/10/season/1': ['Netflix'],
      '/tv/10/season/2': [],
    },
  })
  const { shows } = await sync()
  assert.deepEqual(names(shows[1]), ['netflix'])
  assert.deepEqual(names(shows[2]), ['netflix', 'disney'])
  assert.deepEqual(names(shows[3]), ['netflix', 'disney'])
})

test("only a show not matched to TMDB uses AniList's platforms", async () => {
  const links = [
    link('Netflix', 'https://www.netflix.com/title/1'),
    link('HIDIVE', 'https://www.hidive.com/tv/1', { isDisabled: true }),
    link('Crunchyroll', 'https://evil.example/crunchyroll.com'),
  ]
  fakeSources({
    listed: [1, 2],
    animeList: [{ mal_id: 1, themoviedb_id: { movie: [20] } }],
    tmdb: { '/movie/20': [] },
    links: { 1: links, 2: links },
  })
  const { shows } = await sync()
  assert.deepEqual(names(shows[1]), [])
  assert.deepEqual(shows[2], {
    platforms: [
      { platform: 'crunchyroll', url: null },
      { platform: 'netflix', url: 'https://www.netflix.com/title/1' },
    ],
    tmdbUrl: null,
    checkedAt: NOW.toISOString(),
  })
})

const saved = (checkedAt: string): ShowPlatforms => ({
  platforms: [{ platform: 'hidive', url: null }],
  tmdbUrl: null,
  checkedAt,
})

test('looks up new and week-old shows only, and drops shows off the lists', async () => {
  const urls = fakeSources({
    listed: [1, 2, 3],
    animeList: [tv(1, 10), tv(2, 20), tv(3, 30)],
    tmdb: { '/tv/10': ['Netflix'], '/tv/30': ['Netflix'] },
  })
  const fresh = saved(daysAgo(6))
  const { shows } = await sync({ 2: fresh, 3: saved(daysAgo(7)), 4: fresh })
  assert.deepEqual(Object.keys(shows), ['1', '2', '3'])
  assert.deepEqual(names(shows[1]), ['netflix'])
  assert.deepEqual(shows[2], fresh)
  assert.deepEqual(names(shows[3]), ['netflix'])
  assert.equal(
    urls.some((url) => url.includes('/tv/20')),
    false
  )
})

test('a failed lookup keeps the last known platforms, still due the next day', async () => {
  const old = saved(daysAgo(8))
  fakeSources({
    listed: [1, 2],
    animeList: [tv(1, 10), tv(2, 20)],
    tmdb: { '/tv/10': { status: 500 }, '/tv/20': ['Netflix'] },
  })
  const { shows } = await sync({ 1: old })
  assert.deepEqual(shows[1], old)
  assert.deepEqual(names(shows[2]), ['netflix'])
})

test('without AniList or a TMDB token nothing changes, but the day counts as checked', async () => {
  const old = saved(daysAgo(8))
  fakeSources({
    listed: [1],
    animeList: [tv(1, 10)],
    tmdb: { '/tv/10': ['Netflix'] },
    aniListStatus: 500,
  })
  for (const token of ['tmdb', '']) {
    const { shows, state } = await sync({ 1: old }, token)
    assert.deepEqual(shows, { 1: old })
    assert.equal(state.meta?.platformsCheckedAt, NOW.toISOString())
  }
})
