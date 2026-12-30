import { NextResponse } from 'next/server'
import { withErrorResponse } from '@/lib/api-route'
import { NO_STORE_HEADERS, readRepoFiles } from '@/lib/github'

export const dynamic = 'force-dynamic'

// Each show's platforms in Canada, as the checker last saved them (ADR 0006).
export async function GET() {
  return withErrorResponse(
    { status: 500, headers: NO_STORE_HEADERS },
    async () => {
      const { files } = await readRepoFiles(['platforms.json'])
      return NextResponse.json(
        { platforms: files['platforms.json'].shows },
        { headers: NO_STORE_HEADERS }
      )
    }
  )
}
