// Looks a show up on its provider through the provider's adapter, and owns the
// rules that span providers: one login alert per run (until the provider
// answers again), later shows on a provider that failed its login skip it,
// and the AniList fallback for providers that have one.
import { getLatestAiredEpisode } from './anilist.ts'
import type { Alerts } from './alerts.ts'
import { crunchyrollAdapter } from './crunchyroll.ts'
import { createDisneyAdapter } from './disney.ts'
import { netflixAdapter } from './netflix.ts'
import {
  ProviderLoginError,
  type ProviderAdapter,
  type ProviderAdapters,
} from './provider-adapter.ts'
import { getShowWatchUrl, providerLabel } from '../shared/shows.ts'
import type { EpisodeSnapshot } from './types.ts'
import type { Show, StateFile } from '../shared/types.ts'

export type { ProviderAdapters }

/** The real providers for one check run (Disney+ keeps its login per run). */
export function createProviderAdapters(): ProviderAdapters {
  return {
    crunchyroll: crunchyrollAdapter,
    netflix: netflixAdapter,
    disney: createDisneyAdapter(),
  }
}

export type LatestAiredEpisode = typeof getLatestAiredEpisode

/**
 * Provider lookups for one check run. A provider-login failure sends its alert
 * once (until the provider answers again) and is remembered for the rest of
 * the run: later shows on that provider skip it, going straight to AniList
 * where the provider has that fallback.
 */
export function createProviderLookup({
  alerts,
  state,
  now,
  noteStateChange,
  providers = createProviderAdapters(),
  latestAiredEpisode = getLatestAiredEpisode,
}: {
  alerts: Alerts
  state: StateFile
  now: Date
  noteStateChange: (reason: string) => void
  providers?: ProviderAdapters
  latestAiredEpisode?: LatestAiredEpisode
}) {
  const loginFailed = new Set<ProviderAdapter>()

  async function setLoginAlert(adapter: ProviderAdapter): Promise<void> {
    const { login } = adapter
    if (!login) return
    if (state.meta?.[login.flag]) {
      console.log(`  ${login.alertName} already sent; skipping`)
      return
    }

    await alerts.send({
      kind: 'provider-login',
      provider: adapter.provider as 'netflix' | 'disney',
    })

    state.meta = { ...state.meta, [login.flag]: now.toISOString() }
    noteStateChange(login.setReason)
  }

  function clearLoginAlert(adapter: ProviderAdapter, show: Show): void {
    const { login } = adapter
    if (!login || !state.meta?.[login.flag]) return
    state.meta = { ...state.meta, [login.flag]: null }
    noteStateChange(`${login.clearedReason} ${show.title || show.id}`)
  }

  /** The provider's answer; null after a login failure (this run or now). */
  async function askProvider(
    adapter: ProviderAdapter,
    show: Show,
    providerId: string
  ): Promise<EpisodeSnapshot | null> {
    const label = providerLabel(adapter.provider)
    if (loginFailed.has(adapter)) {
      console.log(
        adapter.aniListFallback
          ? `  ${label} login failed earlier this run; trying AniList fallback`
          : `  Skipping ${label} show (login failed earlier this run)`
      )
      return null
    }

    let snapshot: EpisodeSnapshot | null
    try {
      snapshot = await adapter.latestEpisode(providerId)
    } catch (error) {
      if (!(error instanceof ProviderLoginError)) {
        throw error
      }
      console.error(`  ${label} login failed: ${error.message}`)
      loginFailed.add(adapter)
      await setLoginAlert(adapter)
      return null
    }

    clearLoginAlert(adapter, show)
    if (!snapshot && adapter.aniListFallback) {
      console.log(`  ${label} returned no episodes; trying AniList fallback`)
    }
    return snapshot
  }

  async function aniListFallback(
    adapter: ProviderAdapter,
    show: Show,
    providerId: string,
    expectedAt: Date
  ): Promise<EpisodeSnapshot | null> {
    if (!show.malId) {
      console.log('  AniList fallback unavailable: show has no malId')
      return null
    }
    if (now.getTime() < expectedAt.getTime()) {
      console.log('  AniList fallback skipped: before the next drop')
      return null
    }

    const aired = await latestAiredEpisode(show.malId, now)
    if (!aired) {
      return null
    }
    console.log(
      `  AniList fallback: latest aired episode ${aired.episodeNumber}`
    )

    return {
      provider: adapter.provider,
      seriesId: providerId,
      seriesTitle: aired.seriesTitle || show.title,
      seasonId: providerId,
      seasonTitle: 'Season 1',
      episode: {
        id: `anilist-${show.malId}-${aired.episodeNumber}`,
        episode: aired.episodeNumber,
        availableAt: null,
      },
      watchUrl: getShowWatchUrl(show),
      seasonNumbered: true,
    }
  }

  /** The show's ID on its provider; throws when it's missing. */
  function resolveId(show: Show): string {
    return providers[show.provider].resolveId(show)
  }

  /**
   * The show's episode snapshot from its provider (or AniList), or null
   * (already logged) when there is nothing to decide on this run.
   */
  async function lookUpEpisode(
    show: Show,
    expectedAt: Date
  ): Promise<EpisodeSnapshot | null> {
    const adapter = providers[show.provider]
    const providerId = adapter.resolveId(show)
    const snapshot =
      (await askProvider(adapter, show, providerId)) ??
      (adapter.aniListFallback
        ? await aniListFallback(adapter, show, providerId, expectedAt)
        : null)
    if (!snapshot) {
      console.log(`  No available episodes found for ${show.id}`)
    }
    return snapshot
  }

  return { resolveId, lookUpEpisode }
}
