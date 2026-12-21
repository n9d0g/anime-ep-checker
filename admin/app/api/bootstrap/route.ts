import { NextResponse } from 'next/server'
import { withErrorResponse } from '@/lib/api-route'
import { getReturningShows } from '@/lib/awaiting-return'
import { NO_STORE_HEADERS, readRepoFiles } from '@/lib/github'
import type { PlanToWatchSnapshotEntry, StateFile } from '@shared/types'
import type { ShowStateSummary } from '@/lib/types'

export const dynamic = 'force-dynamic'

function toSummaryMap(state: StateFile): Record<string, ShowStateSummary> {
  const result: Record<string, ShowStateSummary> = {}

  for (const [showId, showState] of Object.entries(state.shows ?? {})) {
    result[showId] = {
      lastEpisodeNumber: showState.lastEpisodeNumber,
      lastEpisodeTitle: showState.lastEpisodeTitle,
      lastNotifiedAt: showState.lastNotifiedAt,
      watchedEpisode: null,
      airingSchedule: showState.airingSchedule ?? null,
      officialSiteUrl: showState.officialSiteUrl,
      announcedBreak: showState.announcedBreak ?? null,
    }
  }

  return result
}

/** Plan to watch shows the checker alerted as having started airing. */
function airingPlanToWatch(state: StateFile): PlanToWatchSnapshotEntry[] {
  const alerts = state.meta?.planToWatchAlerts ?? {}
  return (state.meta?.planToWatch?.entries ?? []).filter(
    (entry) => alerts[String(entry.malId)]?.reason === 'airing'
  )
}

export async function GET() {
  return withErrorResponse(
    { status: 500, headers: NO_STORE_HEADERS },
    async () => {
      const { files, versions } = await readRepoFiles([
        'shows.json',
        'state.json',
      ])
      const state = files['state.json']

      return NextResponse.json(
        {
          shows: files['shows.json'].shows,
          showsVersion: versions['shows.json'],
          showStates: toSummaryMap(state),
          airingPlanToWatch: airingPlanToWatch(state),
          returningShows: getReturningShows(state),
        },
        { headers: NO_STORE_HEADERS }
      )
    }
  )
}
