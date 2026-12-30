'use client'

import { useCachedResource } from '@/app/components/useCachedResource'
import { apiFetch } from '@/lib/api-fetch'
import { cacheKeys } from '@/lib/client-cache'
import type { PlatformsByMalId } from '@/lib/platforms'

const NONE: PlatformsByMalId = {}

async function fetchPlatforms(): Promise<PlatformsByMalId> {
  const data = await apiFetch<{ platforms?: PlatformsByMalId }>(
    '/api/platforms',
    { errorMessage: 'Failed to load platforms' }
  )
  return data.platforms ?? {}
}

/**
 * Every show's platforms, by MAL ID. Extra detail on a list, so a failure is
 * only logged: `loaded` stays false and the list shows without them.
 */
export function usePlatforms(): { shows: PlatformsByMalId; loaded: boolean } {
  const { data } = useCachedResource({
    cacheKey: cacheKeys.platforms,
    fetch: fetchPlatforms,
    isUsable: () => true,
    onError: (error) => {
      console.warn('Platforms unavailable:', error)
    },
  })
  return { shows: data ?? NONE, loaded: data !== null }
}
