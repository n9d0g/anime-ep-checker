import { NextResponse } from 'next/server'
import { withErrorResponse } from '@/lib/api-route'
import { moveErrorStatus, putOnHold } from '@/lib/moves'

interface PutOnHoldBody {
  showId?: string
}

// Put on hold: Watching → On hold (lib/moves.ts).
export async function POST(request: Request) {
  return withErrorResponse({ status: moveErrorStatus }, async () => {
    const body = (await request.json()) as PutOnHoldBody
    const showId = body.showId?.trim()
    if (!showId) {
      throw new Error('showId is required')
    }

    const result = await putOnHold({ showId })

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
