// Fake streaming providers for tests: the real ID parsing, with the latest
// episode answered by the test. Throw a ProviderLoginError (or NetflixAuthError
// / DisneyAuthError) from `latest` to fail a login.
import type { ProviderAdapters } from './provider-adapter.ts'
import { createProviderAdapters } from './provider-lookup.ts'
import type { EpisodeSnapshot } from './types.ts'
import type { Show } from '../shared/types.ts'

export type FakeLatestEpisode = (show: Show) => Promise<EpisodeSnapshot | null>

/**
 * Providers whose latest episode comes from `latest`, called with the show
 * the provider ID belongs to. `calls` lists the show IDs asked, in order.
 */
export function fakeProviders(
  shows: Show[],
  latest: FakeLatestEpisode
): ProviderAdapters & { calls: string[] } {
  const real = createProviderAdapters()
  const calls: string[] = []
  const fake = (provider: keyof ProviderAdapters) => ({
    ...real[provider],
    latestEpisode: async (id: string) => {
      const show = shows.find(
        (item) =>
          item.provider === provider && real[provider].resolveId(item) === id
      )
      if (!show) {
        throw new Error(`No fake ${provider} show with ID ${id}`)
      }
      calls.push(show.id)
      return latest(show)
    },
  })
  return {
    crunchyroll: fake('crunchyroll'),
    netflix: fake('netflix'),
    disney: fake('disney'),
    calls,
  }
}
