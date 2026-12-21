import { getShowState } from './compare.ts'
import type { Alerts } from './alerts.ts'
import { fetchMalAnimeDetails } from './mal.ts'
import type { Show, StateFile } from '../shared/types.ts'

const MAL_SCORE_ALERT_DELTA = 0.05

interface MalScoreSyncResult {
  changed: boolean
  reasons: string[]
}

export async function syncMalScoreAlerts({
  shows,
  state,
  alerts,
  now = new Date(),
}: {
  shows: Show[]
  state: StateFile
  alerts: Alerts
  now?: Date
}): Promise<MalScoreSyncResult> {
  let changed = false
  const reasons: string[] = []
  const showTitle = (show: Show) => show.title || show.id

  for (const show of shows) {
    if (!show.malId) continue

    const showState = getShowState(state, show.id)
    if (!showState) continue

    const result = await fetchMalAnimeDetails(show.malId)
    if (result.status !== 'ok' || result.details.meanScore === null) {
      continue
    }

    const currentScore = result.details.meanScore
    const previousScore = showState.malMeanScore ?? null

    if (previousScore === null) {
      if (currentScore !== previousScore) {
        state.shows[show.id] = {
          ...showState,
          malMeanScore: currentScore,
        }
        reasons.push(
          `MAL score stored ${showTitle(show)} ${currentScore.toFixed(2)}`
        )
        changed = true
      }
      continue
    }

    if (currentScore === previousScore) {
      continue
    }

    const delta = Math.abs(currentScore - previousScore)
    if (delta < MAL_SCORE_ALERT_DELTA) {
      console.log(
        `  MAL score change for ${showTitle(show)} below threshold (${delta.toFixed(2)} < ${MAL_SCORE_ALERT_DELTA}); ignoring`
      )
      continue
    }

    const direction = currentScore > previousScore ? 'pickup' : 'drop'

    await alerts.send({
      kind: 'mal-score',
      show,
      previousScore,
      newScore: currentScore,
      direction,
      coverUrl: result.details.coverUrl,
    })

    state.shows[show.id] = {
      ...showState,
      malMeanScore: currentScore,
      malScoreAlertedAt: now.toISOString(),
    }
    reasons.push(
      `MAL score ${showTitle(show)} ${previousScore.toFixed(2)}→${currentScore.toFixed(2)}`
    )
    changed = true
  }

  return { changed, reasons }
}
