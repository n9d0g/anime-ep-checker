import { NextResponse } from 'next/server'
import { withErrorResponse } from '@/lib/api-route'
import { finish, moveErrorStatus } from '@/lib/moves'

interface FinishBody {
  showId?: string
  score?: number
}

// Finish: Watching → Watched, with a score (lib/moves.ts).
export async function POST(request: Request) {
  return withErrorResponse({ status: moveErrorStatus }, async () => {
    const body = (await request.json()) as FinishBody
    const showId = body.showId?.trim()
    if (!showId) {
      throw new Error('showId is required')
    }

    const result = await finish({ showId, score: Number(body.score) })

    return NextResponse.json({
      ok: true,
      show: result.show,
      changed: result.changed,
      cleanupTriggered: result.workflowTriggered,
      showsVersion: result.versions['shows.json'],
      showsVersionBefore: result.versionsBefore['shows.json'],
    })
  })
}
