import assert from 'node:assert/strict'
import { afterEach, test, vi } from 'vite-plus/test'
import { createAlerts, type Alert } from './alerts.ts'
import type { Show } from '../shared/types.ts'

const show: Show = {
  id: 'frieren',
  title: 'Frieren',
  provider: 'crunchyroll',
  schedule: {
    mode: 'ongoing',
    startAt: '2026-10-03T15:00:00.000Z',
    startEpisode: 1,
    episodeCount: null,
    premiereBatchSize: 1,
  },
}

function dropAlert(loads: string[]): Alert {
  return {
    kind: 'drop',
    show,
    latestSnapshot: {
      provider: 'crunchyroll',
      seriesId: 'series',
      seriesTitle: 'Frieren',
      seasonId: 'season-1',
      seasonTitle: 'Season 1',
      episode: { id: 'ep-3', episode: '3' },
      watchUrl: '',
    },
    episodeNumber: 3,
    timingStatus: 'on-time',
    expectedDropAt: '2026-10-17T15:00:00.000Z',
    loadExtras: async () => {
      loads.push('extras')
      return {}
    },
  }
}

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  vi.restoreAllMocks()
})

function failOnFetch() {
  globalThis.fetch = (async () => {
    throw new Error('Unexpected fetch')
  }) as typeof fetch
}

test('a dry run logs the alert, sends nothing and skips the drop extras', async () => {
  failOnFetch()
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const loads: string[] = []
  const alerts = createAlerts({
    dryRun: true,
    discord: { webhookUrl: 'https://discord.test/webhook' },
  })

  assert.equal(await alerts.send(dropAlert(loads)), 'skipped')

  assert.deepEqual(loads, [])
  assert.deepEqual(log.mock.calls, [
    ['  Would send drop alert for Frieren ep 3'],
  ])
})

// #145: with no Discord config, every alert is skipped the same way.
test('without Discord config, the drop extras are not fetched', async () => {
  failOnFetch()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const loads: string[] = []
  const alerts = createAlerts({ dryRun: false, discord: {} })

  assert.equal(await alerts.send(dropAlert(loads)), 'skipped')
  assert.deepEqual(loads, [])
})
