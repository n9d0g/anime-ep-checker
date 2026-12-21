import { NextResponse } from 'next/server'
import { withErrorResponse } from '@/lib/api-route'
import { NO_STORE_HEADERS, readRepoFiles } from '@/lib/github'
import { fetchWatchedByShowId } from '@/lib/mal-watched'

export const dynamic = 'force-dynamic'

export async function GET() {
  return withErrorResponse(
    { status: 500, headers: NO_STORE_HEADERS },
    async () => {
      const { files } = await readRepoFiles(['shows.json'])
      const { watchedByShowId, malDown } = await fetchWatchedByShowId(
        files['shows.json'].shows
      )

      return NextResponse.json(
        { watchedByShowId, malDown },
        { headers: NO_STORE_HEADERS }
      )
    }
  )
}
