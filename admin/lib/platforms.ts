import {
  PLATFORMS,
  type Platform,
  type PlatformsFile,
  type ShowPlatforms,
} from '@shared/platforms'
import type { ShowProvider } from '@shared/types'

export const PLATFORM_LABELS: Record<Platform, string> = {
  crunchyroll: 'Crunchyroll',
  netflix: 'Netflix',
  disney: 'Disney+',
  prime: 'Prime Video',
  hidive: 'HIDIVE',
}

/** What /api/platforms answers: each show's platforms, by MAL ID. */
export type PlatformsByMalId = PlatformsFile['shows']

/** The service the checker watches a show on, and the URL you saved for it. */
export interface ShowProviderLink {
  provider: ShowProvider
  url: string | null
}

export interface PlatformChoice {
  platform: Platform
  /** The show there, else TMDB's page of where to watch it, else null. */
  url: string | null
}

/**
 * A show's platforms in the order they're shown: its provider first, with
 * your URL, even when no source lists it.
 */
export function listPlatforms(
  found: ShowPlatforms | null,
  own: ShowProviderLink | null = null
): PlatformChoice[] {
  const fallback = found?.tmdbUrl ?? null
  const choices = (found?.platforms ?? []).map(({ platform, url }) => ({
    platform,
    url: url ?? fallback,
  }))
  if (!own) return choices
  const listed = choices.find((choice) => choice.platform === own.provider)
  return [
    { platform: own.provider, url: own.url || (listed?.url ?? fallback) },
    ...choices.filter((choice) => choice !== listed),
  ]
}

function isOn(
  shows: PlatformsByMalId,
  malId: number,
  platform: Platform
): boolean {
  return Boolean(
    shows[malId]?.platforms.some((item) => item.platform === platform)
  )
}

/** The platforms at least one of these shows is on, for a filter's choices. */
export function platformsAmong(
  shows: PlatformsByMalId,
  malIds: number[]
): Platform[] {
  return PLATFORMS.filter((platform) =>
    malIds.some((malId) => isOn(shows, malId, platform))
  )
}

export function filterByPlatform<T extends { malId: number }>(
  entries: T[],
  shows: PlatformsByMalId,
  platform: Platform | null
): T[] {
  return platform
    ? entries.filter((entry) => isOn(shows, entry.malId, platform))
    : entries
}
