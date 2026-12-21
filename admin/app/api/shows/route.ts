import { NextResponse } from 'next/server'
import { withErrorResponse } from '@/lib/api-route'
import { NO_STORE_HEADERS, readRepoFiles } from '@/lib/github'

export const dynamic = 'force-dynamic'

export async function GET() {
  return withErrorResponse(
    { status: 500, headers: NO_STORE_HEADERS },
    async () => {
      const { files, versions } = await readRepoFiles(['shows.json'])
      return NextResponse.json(
        {
          shows: files['shows.json'].shows,
          showsVersion: versions['shows.json'],
        },
        { headers: NO_STORE_HEADERS }
      )
    }
  )
}
