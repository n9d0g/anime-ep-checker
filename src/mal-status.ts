import type { Alerts } from './alerts.ts'
import { probeMalHealth, type MalHealth } from './mal.ts'
import type { StateFile } from '../shared/types.ts'

interface MalStatusSyncResult {
  changed: boolean
  reasons: string[]
}

/**
 * Sends one Discord alert when MAL goes down and one when it comes back,
 * using `meta.malDownSince` to remember an outage between runs.
 */
export async function syncMalStatusAlerts({
  state,
  alerts,
  now = new Date(),
  probe = probeMalHealth,
}: {
  state: StateFile
  alerts: Alerts
  now?: Date
  probe?: () => Promise<MalHealth>
}): Promise<MalStatusSyncResult> {
  const health = await probe()
  if (health === 'not_configured') {
    return { changed: false, reasons: [] }
  }

  const downSince = state.meta?.malDownSince ?? null

  if (health === 'down' && !downSince) {
    const since = now.toISOString()
    await alerts.send({ kind: 'mal-status', status: 'down', downSince: since })

    state.meta = { ...state.meta, malDownSince: since }
    return { changed: true, reasons: ['MAL down alert'] }
  }

  if (health === 'up' && downSince) {
    await alerts.send({ kind: 'mal-status', status: 'up', downSince, now })

    state.meta = { ...state.meta, malDownSince: null }
    return { changed: true, reasons: ['MAL recovered alert'] }
  }

  if (health === 'down') {
    console.log(`  MAL still down (since ${downSince}); alert already sent`)
  }

  return { changed: false, reasons: [] }
}
