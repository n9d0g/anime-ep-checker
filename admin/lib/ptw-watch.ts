import { normalizeBroadcastTime, RELEASE_BUFFER_MS } from './broadcast'
import { slugify } from './slugify'
import { fromDatetimeLocalValue, toDatetimeLocalValue } from './time'
import { emptyShowForm } from './show-form'
import {
  parseDisneyIdFromUrl,
  parseNetflixIdFromUrl,
  parseSeriesIdFromUrl,
} from '@shared/provider-urls'
import type { ShowPlatforms } from '@shared/platforms'
import type { PlanToWatchSnapshotEntry, ShowProvider } from '@shared/types'
import type { ShowFormValues } from './types'

type UnknownWatchField = 'provider' | 'startAt' | 'episodeCount'

const FULL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

export function suggestStartAt(entry: PlanToWatchSnapshotEntry): string {
  const startDate = entry.startDate?.trim() ?? ''
  if (!FULL_DATE_PATTERN.test(startDate)) {
    return ''
  }

  const time = entry.broadcast?.startTime
    ? normalizeBroadcastTime(entry.broadcast.startTime)
    : null
  if (!time) {
    return ''
  }

  const broadcastAt = fromDatetimeLocalValue(`${startDate}T${time}`)
  if (!broadcastAt) {
    return ''
  }

  return toDatetimeLocalValue(
    new Date(new Date(broadcastAt).getTime() + RELEASE_BUFFER_MS).toISOString()
  )
}

export function hasKnownStartAt(entry: PlanToWatchSnapshotEntry): boolean {
  return Boolean(suggestStartAt(entry))
}

export function hasKnownEpisodeCount(entry: PlanToWatchSnapshotEntry): boolean {
  return typeof entry.numEpisodes === 'number' && entry.numEpisodes > 0
}

type ProviderFields = Pick<
  ShowFormValues,
  'provider' | 'crunchyrollUrl' | 'netflixUrl' | 'disneyUrl'
>

const PROVIDER_URLS = [
  ['crunchyroll', 'crunchyrollUrl', parseSeriesIdFromUrl],
  ['netflix', 'netflixUrl', parseNetflixIdFromUrl],
  ['disney', 'disneyUrl', parseDisneyIdFromUrl],
] as const

/**
 * The first of Crunchyroll, Netflix and Disney+ the show is known to be on,
 * and each one's URL when it names the title (an old-style Crunchyroll link
 * doesn't, and the checker needs that).
 */
function knownProviderFields(
  platforms: ShowPlatforms | null
): Partial<ProviderFields> {
  const fields: Partial<ProviderFields> = {}
  for (const [provider, urlKey, parseId] of PROVIDER_URLS) {
    const found = platforms?.platforms.find(
      (item) => item.platform === provider
    )
    if (!found) continue
    fields.provider ??= provider satisfies ShowProvider
    if (found.url && parseId(found.url)) {
      fields[urlKey] = found.url
    }
  }
  return fields
}

/** Whether the preselected provider's URL is filled in too. */
function hasKnownProviderUrl(platforms: ShowPlatforms | null): boolean {
  const fields = knownProviderFields(platforms)
  return PROVIDER_URLS.some(
    ([provider, urlKey]) =>
      provider === fields.provider && Boolean(fields[urlKey])
  )
}

function unknownWatchFields(
  entry: PlanToWatchSnapshotEntry,
  platforms: ShowPlatforms | null
): UnknownWatchField[] {
  const fields: UnknownWatchField[] = hasKnownProviderUrl(platforms)
    ? []
    : ['provider']

  if (!hasKnownStartAt(entry)) {
    fields.push('startAt')
  }

  if (!hasKnownEpisodeCount(entry)) {
    fields.push('episodeCount')
  }

  return fields
}

export function unknownWatchFieldLabels(
  entry: PlanToWatchSnapshotEntry,
  platforms: ShowPlatforms | null = null
): string[] {
  return unknownWatchFields(entry, platforms).map((field) => {
    if (field === 'provider') {
      return 'streaming service and URL'
    }
    if (field === 'startAt') {
      return 'start date and time'
    }
    return 'number of episodes'
  })
}

export function watchFormDefaults(
  entry: PlanToWatchSnapshotEntry,
  platforms: ShowPlatforms | null = null
): ShowFormValues {
  const form = emptyShowForm()
  const episodeCountKnown = hasKnownEpisodeCount(entry)

  return {
    ...form,
    ...knownProviderFields(platforms),
    title: entry.title,
    malId: String(entry.malId),
    schedule: {
      ...form.schedule,
      startAt: suggestStartAt(entry),
      episodeCount: episodeCountKnown ? String(entry.numEpisodes) : '',
      startEpisode: '1',
      premiereBatchSize: '1',
    },
  }
}

export function uniqueShowId(
  title: string,
  malId: number,
  existingIds: Iterable<string>
): string {
  const taken = new Set(existingIds)
  const base = slugify(title) || `mal-${malId}`
  if (!taken.has(base)) {
    return base
  }

  const withMal = slugify(`${title}-${malId}`) || `mal-${malId}`
  if (!taken.has(withMal)) {
    return withMal
  }

  let suffix = 2
  while (taken.has(`${withMal}-${suffix}`)) {
    suffix += 1
  }
  return `${withMal}-${suffix}`
}
