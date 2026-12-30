import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import { filterByPlatform, listPlatforms, platformsAmong } from './platforms'
import type { ShowPlatforms } from '@shared/platforms'

const TMDB_URL = 'https://www.themoviedb.org/tv/1/watch?locale=CA'

function found(
  platforms: ShowPlatforms['platforms'],
  tmdbUrl: string | null = TMDB_URL
): ShowPlatforms {
  return { platforms, tmdbUrl, checkedAt: '2026-12-30T12:00:00.000Z' }
}

const CRUNCHYROLL = {
  platform: 'crunchyroll',
  url: 'https://www.crunchyroll.com/series/A',
} as const
const PRIME = { platform: 'prime', url: null } as const

test("a platform with no link opens TMDB's page", () => {
  assert.deepEqual(listPlatforms(found([CRUNCHYROLL, PRIME])), [
    CRUNCHYROLL,
    { platform: 'prime', url: TMDB_URL },
  ])
  assert.deepEqual(listPlatforms(found([PRIME], null)), [PRIME])
  assert.deepEqual(listPlatforms(null), [])
})

test('the provider comes first with its saved URL, listed or not', () => {
  const own = { provider: 'netflix', url: 'https://netflix.com/mine' } as const
  const first = { platform: 'netflix', url: 'https://netflix.com/mine' }
  assert.deepEqual(listPlatforms(found([CRUNCHYROLL]), own), [
    first,
    CRUNCHYROLL,
  ])
  assert.deepEqual(
    listPlatforms(
      found([CRUNCHYROLL, { platform: 'netflix', url: 'https://other' }]),
      own
    ),
    [first, CRUNCHYROLL]
  )
  assert.deepEqual(listPlatforms(null, own), [first])
})

test('the filter offers only platforms in the list, and keeps shows on the chosen one', () => {
  const shows = { 1: found([CRUNCHYROLL]), 2: found([PRIME]), 3: found([]) }
  const entries = [{ malId: 1 }, { malId: 3 }, { malId: 4 }]
  assert.deepEqual(
    platformsAmong(
      shows,
      entries.map((entry) => entry.malId)
    ),
    ['crunchyroll']
  )
  assert.deepEqual(filterByPlatform(entries, shows, 'crunchyroll'), [
    { malId: 1 },
  ])
  assert.deepEqual(filterByPlatform(entries, shows, null), entries)
})
