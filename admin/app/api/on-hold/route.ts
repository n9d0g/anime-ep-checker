import { NextResponse } from 'next/server'
import { tryDispatchCheckWorkflow, withErrorResponse } from '@/lib/api-route'
import { setAwaitingReturn } from '@/lib/awaiting-return'
import { readRepoFiles, updateRepoFiles } from '@/lib/github'
import { moveErrorStatus, restore } from '@/lib/moves'
import type { OnHoldSnapshotEntry } from '@shared/types'

export const dynamic = 'force-dynamic'

export async function GET() {
  return withErrorResponse({ status: 500 }, async () => {
    const { files } = await readRepoFiles(['state.json'])
    const state = files['state.json']
    return NextResponse.json({
      onHold: state.meta?.onHold ?? null,
      returnAnnouncements: state.meta?.returnAnnouncements ?? {},
    })
  })
}

interface RestoreBody {
  showId?: string
}

// Restore: On hold → Watching (lib/moves.ts).
export async function POST(request: Request) {
  return withErrorResponse({ status: moveErrorStatus }, async () => {
    const body = (await request.json()) as RestoreBody
    const showId = body.showId?.trim()
    if (!showId) {
      throw new Error('showId is required')
    }

    const result = await restore({ showId })

    return NextResponse.json({
      ok: true,
      show: result.show,
      changed: result.changed,
      alreadyWatching: result.alreadyWatching,
      workflowTriggered: result.workflowTriggered,
    })
  })
}

interface AwaitingReturnBody {
  showId?: string
  awaitingReturn?: boolean
  officialNewsUrl?: string | null
}

// Marks or unmarks a show awaiting return. Marking runs a check, so its news
// is read straight away rather than at the next daily check.
export async function PATCH(request: Request) {
  return withErrorResponse({ status: 400 }, async () => {
    const body = (await request.json()) as AwaitingReturnBody
    const showId = body.showId?.trim()
    if (!showId) {
      throw new Error('showId is required')
    }
    if (typeof body.awaitingReturn !== 'boolean') {
      throw new Error('awaitingReturn must be true or false')
    }
    const awaiting = body.awaitingReturn

    let entry: OnHoldSnapshotEntry | undefined
    await updateRepoFiles(
      ['state.json'],
      ({ 'state.json': state }) => {
        const next = setAwaitingReturn(
          state,
          showId,
          { awaiting, officialNewsUrl: body.officialNewsUrl },
          new Date()
        )
        entry = next.meta?.onHold?.entries.find(
          (item) => item.show.id === showId
        )
        return { 'state.json': next }
      },
      awaiting
        ? `chore: mark ${showId} awaiting return`
        : `chore: stop checking ${showId} for its return`
    )

    const workflowTriggered = awaiting
      ? await tryDispatchCheckWorkflow(false)
      : false

    return NextResponse.json({ ok: true, entry, workflowTriggered })
  })
}
