import { NextResponse } from 'next/server'
import { parseMalId, withErrorResponse } from '@/lib/api-route'
import {
  moveErrorStatus,
  startWatching,
  type StartWatchingInput,
} from '@/lib/moves'

export const dynamic = 'force-dynamic'

type StartWatchingBody = Partial<Omit<StartWatchingInput, 'malId'>> & {
  malId?: number
}

// Start watching: Plan to watch → Watching (lib/moves.ts).
export async function POST(request: Request) {
  return withErrorResponse({ status: moveErrorStatus }, async () => {
    const body = (await request.json()) as StartWatchingBody
    const malId = parseMalId(Number(body.malId))
    const title = body.title?.trim() ?? ''

    if (!title) {
      throw new Error('title is required')
    }

    if (!body.provider || !body.schedule) {
      throw new Error('provider and schedule are required')
    }

    const result = await startWatching({
      malId,
      title,
      titleEnglish: body.titleEnglish,
      provider: body.provider,
      crunchyrollUrl: body.crunchyrollUrl,
      netflixUrl: body.netflixUrl,
      disneyUrl: body.disneyUrl,
      schedule: body.schedule,
    })

    return NextResponse.json({
      ok: true,
      show: result.show,
      changed: result.changed,
      alreadyWatching: result.alreadyWatching,
      workflowTriggered: result.workflowTriggered,
    })
  })
}
