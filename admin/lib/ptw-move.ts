import { apiFetch } from './api-fetch'
import type { PlanToWatchSnapshotEntry } from '@shared/types'
import type { ShowFormValues } from './types'

/**
 * Start watching: moves a Plan to watch show to Watching, marking it watching
 * on MAL first. Shared by the Plan to watch page and the Watching inbox.
 */
export async function requestMoveToWatching(
  entry: PlanToWatchSnapshotEntry,
  values: ShowFormValues
): Promise<MoveToWatchingResult> {
  return apiFetch('/api/ptw/watch', {
    method: 'POST',
    json: {
      malId: entry.malId,
      title: entry.title,
      titleEnglish: entry.titleEnglish,
      provider: values.provider,
      crunchyrollUrl: values.crunchyrollUrl,
      netflixUrl: values.netflixUrl,
      disneyUrl: values.disneyUrl,
      schedule: values.schedule,
    },
    errorMessage: 'Failed to move show to watching',
  })
}

/** What a move into Watching (Start watching or Restore) reports. */
export interface MoveToWatchingResult {
  alreadyWatching?: boolean
  workflowTriggered?: boolean
}

/** The toast after a move into Watching, by what the server did. */
export function moveToWatchingMessage(result: MoveToWatchingResult): string {
  if (result.alreadyWatching) {
    return 'Already in Watching.'
  }
  return result.workflowTriggered
    ? 'Moved to watching. The dashboard will refresh shortly.'
    : 'Moved to watching.'
}
