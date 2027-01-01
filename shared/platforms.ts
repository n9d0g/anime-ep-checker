/** The platforms a show can be on, and how they're saved (ADR 0006). */

/** Shown in this order. */
export const PLATFORMS = [
  'crunchyroll',
  'netflix',
  'disney',
  'prime',
  'hidive',
] as const

export type Platform = (typeof PLATFORMS)[number]

export interface PlatformLink {
  platform: Platform
  /** The show on the platform, or null when no source had a link. */
  url: string | null
}

export interface ShowPlatforms {
  platforms: PlatformLink[]
  /** TMDB's page of where to watch it in Canada; null when it isn't matched. */
  tmdbUrl: string | null
  checkedAt: string
}

/** platforms.json: written by the checker, only read by the admin. */
export interface PlatformsFile {
  /** By MAL ID. */
  shows: Record<string, ShowPlatforms>
}

const NAME_PATTERNS: Record<Platform, RegExp> = {
  crunchyroll: /crunchyroll/i,
  netflix: /netflix/i,
  disney: /disney/i,
  prime: /prime video/i,
  hidive: /hidive/i,
}

/**
 * The platform a source's name means, or null for one we don't show. An
 * Amazon add-on channel ("Crunchyroll Amazon Channel") is the service itself.
 */
export function platformFromName(name: string): Platform | null {
  return PLATFORMS.find((id) => NAME_PATTERNS[id].test(name)) ?? null
}
