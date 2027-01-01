import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import {
  hasKnownStartAt,
  suggestStartAt,
  uniqueShowId,
  unknownWatchFieldLabels,
  watchFormDefaults,
} from './ptw-watch'
import type { ShowPlatforms } from '@shared/platforms'
import type { PlanToWatchSnapshotEntry } from '@shared/types'

function entry(
  overrides: Partial<PlanToWatchSnapshotEntry> &
    Pick<PlanToWatchSnapshotEntry, 'malId' | 'title'>
): PlanToWatchSnapshotEntry {
  return {
    status: 'not_yet_aired',
    startDate: null,
    broadcast: null,
    coverUrl: null,
    numEpisodes: null,
    ...overrides,
  }
}

test('suggestStartAt uses a full MAL date plus broadcast time and buffer', () => {
  const suggested = suggestStartAt(
    entry({
      malId: 61323,
      title: 'Ao no Hako Season 2',
      startDate: '2026-10-04',
      broadcast: { dayOfWeek: 'sunday', startTime: '16:30' },
    })
  )

  assert.equal(suggested, '2026-10-04T17:30')
  assert.equal(
    hasKnownStartAt(
      entry({
        malId: 61323,
        title: 'Ao no Hako Season 2',
        startDate: '2026-10-04',
        broadcast: { dayOfWeek: 'sunday', startTime: '16:30' },
      })
    ),
    true
  )
})

test('suggestStartAt treats incomplete dates or missing times as unknown', () => {
  assert.equal(
    suggestStartAt(
      entry({
        malId: 61990,
        title: 'Cyberpunk: Edgerunners 2',
        startDate: '2026-10-20',
        numEpisodes: 10,
      })
    ),
    ''
  )
  assert.equal(
    suggestStartAt(
      entry({
        malId: 59068,
        title: 'Dungeon Meshi Season 2',
        startDate: '2027-10',
      })
    ),
    ''
  )
  assert.equal(
    suggestStartAt(
      entry({
        malId: 62589,
        title: 'Blue Lock: Neo Egoist League',
      })
    ),
    ''
  )
})

test('unknownWatchFieldLabels always asks for provider and other missing fields', () => {
  assert.deepEqual(
    unknownWatchFieldLabels(
      entry({
        malId: 61323,
        title: 'Ao no Hako Season 2',
        startDate: '2026-10-04',
        broadcast: { dayOfWeek: 'sunday', startTime: '16:30' },
        numEpisodes: null,
      })
    ),
    ['streaming service and URL', 'number of episodes']
  )

  assert.deepEqual(
    unknownWatchFieldLabels(
      entry({
        malId: 57,
        title: 'Beck',
        startDate: '2004-10-07',
        broadcast: { dayOfWeek: 'thursday', startTime: '01:30' },
        numEpisodes: 26,
      })
    ),
    ['streaming service and URL']
  )

  assert.deepEqual(
    unknownWatchFieldLabels(
      entry({
        malId: 62589,
        title: 'Blue Lock: Neo Egoist League',
      })
    ),
    ['streaming service and URL', 'start date and time', 'number of episodes']
  )
})

test('watchFormDefaults prefills known episode count and start time', () => {
  const form = watchFormDefaults(
    entry({
      malId: 57,
      title: 'Beck',
      startDate: '2004-10-07',
      broadcast: { dayOfWeek: 'thursday', startTime: '1:30' },
      numEpisodes: 26,
    })
  )

  assert.equal(form.title, 'Beck')
  assert.equal(form.malId, '57')
  assert.equal(form.schedule.startAt, '2004-10-07T02:30')
  assert.equal(form.schedule.episodeCount, '26')
  assert.equal(form.schedule.startEpisode, '1')
})

test('uniqueShowId avoids collisions with existing watching ids', () => {
  assert.equal(uniqueShowId('Beck', 57, []), 'beck')
  assert.equal(uniqueShowId('Beck', 57, ['beck']), 'beck-57')
  assert.equal(uniqueShowId('Beck', 57, ['beck', 'beck-57']), 'beck-57-2')
})

test('watchFormDefaults preselects the first known provider, with URLs that name the title', () => {
  const show = entry({ malId: 1, title: 'Show', numEpisodes: 12 })
  const platforms = (crunchyrollUrl: string): ShowPlatforms => ({
    platforms: [
      { platform: 'crunchyroll', url: crunchyrollUrl },
      { platform: 'netflix', url: 'https://www.netflix.com/title/81' },
      { platform: 'prime', url: null },
    ],
    tmdbUrl: null,
    checkedAt: '2026-12-30T12:00:00.000Z',
  })

  const full = platforms('https://www.crunchyroll.com/series/GABC/show')
  const known = watchFormDefaults(show, full)
  assert.equal(known.provider, 'crunchyroll')
  assert.equal(
    known.crunchyrollUrl,
    'https://www.crunchyroll.com/series/GABC/show'
  )
  assert.equal(known.netflixUrl, 'https://www.netflix.com/title/81')
  assert.deepEqual(unknownWatchFieldLabels(show, full), ['start date and time'])

  // An old-style link has no series ID, so its URL still has to be filled in.
  const old = platforms('https://www.crunchyroll.com/show')
  assert.equal(watchFormDefaults(show, old).provider, 'crunchyroll')
  assert.equal(watchFormDefaults(show, old).crunchyrollUrl, '')
  assert.deepEqual(unknownWatchFieldLabels(show, old), [
    'streaming service and URL',
    'start date and time',
  ])
})

test('watchFormDefaults preselects Netflix when the show is not on Crunchyroll', () => {
  const form = watchFormDefaults(entry({ malId: 1, title: 'Show' }), {
    platforms: [
      { platform: 'netflix', url: 'https://www.netflix.com/title/81' },
    ],
    tmdbUrl: null,
    checkedAt: '2026-12-30T12:00:00.000Z',
  })
  assert.equal(form.provider, 'netflix')
})
