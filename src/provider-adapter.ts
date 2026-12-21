// The shape every streaming provider (Crunchyroll, Netflix, Disney+) has for
// the checker: how to find its ID on a show and its latest episode. The rules
// that span providers (login alerts, the AniList fallback) live in
// provider-lookup.ts.
import type { EpisodeSnapshot } from './types.ts'
import type { Show, ShowProvider } from '../shared/types.ts'

/** The provider refused the checker's login (expired cookie or token). */
export class ProviderLoginError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderLoginError'
  }
}

/** A provider that needs a login, and how its one-time alert reads. */
export interface ProviderLogin {
  /** Set in state.json once the login alert is sent; cleared when it works again. */
  flag: 'netflixCookieAlertSentAt' | 'disneyCookieAlertSentAt'
  alertName: string
  /** State-change reasons. */
  setReason: string
  clearedReason: string
}

export interface ProviderAdapter {
  provider: ShowProvider
  /** The provider's ID for the show; throws when it's missing or unparseable. */
  resolveId(show: Show): string
  /**
   * The latest available episode, or null when there is none. Throws a
   * ProviderLoginError when the login fails.
   */
  latestEpisode(id: string): Promise<EpisodeSnapshot | null>
  login?: ProviderLogin
  /** Ask AniList for the latest aired episode when this provider can't say. */
  aniListFallback: boolean
}

export type ProviderAdapters = Record<ShowProvider, ProviderAdapter>

/** The ID itself when set, else parsed from the URL. */
export function providerIdFrom(
  show: Show,
  label: string,
  id: string | undefined,
  url: string | undefined,
  parse: (url: string) => string | null
): string {
  if (id) return id
  if (url) {
    const parsed = parse(url)
    if (!parsed) {
      throw new Error(`Could not parse ${label} from URL: ${url}`)
    }
    return parsed
  }
  throw new Error(`${label} missing for show ${show.id}`)
}
