// Which platforms carry each show in Canada (ADR 0006): TMDB decides, the
// Fribb/anime-lists file matches MAL IDs to TMDB, and AniList has the links.
import { fetchUserAnimeList } from './mal.ts'
import { sleep } from './sleep.ts'
import {
  PLATFORMS,
  platformFromName,
  type Platform,
  type PlatformLink,
  type PlatformsFile,
  type ShowPlatforms,
} from '../shared/platforms.ts'
import type { Show, StateFile } from '../shared/types.ts'

const COUNTRY = 'CA'
const TMDB_API = 'https://api.themoviedb.org/3'
const TMDB_SITE = 'https://www.themoviedb.org'
const ANILIST_URL = 'https://graphql.anilist.co'
const ANIME_LIST_URL =
  'https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-full.json'

const RECHECK_MS = 7 * 24 * 60 * 60 * 1000
const REQUEST_TIMEOUT_MS = 30_000
const TMDB_CONCURRENCY = 8
const ANILIST_BATCH_SIZE = 50
const MAX_RATE_LIMIT_RETRIES = 2
const MAX_RETRY_WAIT_MS = 60_000

/** Sites whose links work in Canada; amazon.com is the US store. */
const LINK_HOSTS: Record<Platform, string[]> = {
  crunchyroll: ['crunchyroll.com'],
  netflix: ['netflix.com'],
  disney: ['disneyplus.com'],
  prime: ['primevideo.com', 'amazon.ca'],
  hidive: ['hidive.com'],
}

/** A show on TMDB, with the season its MAL entry is when that's known. */
interface TmdbMatch {
  kind: 'tv' | 'movie'
  id: number
  season: number | null
}

interface AnimeListEntry {
  mal_id?: number | null
  themoviedb_id?: { tv?: number; movie?: number | number[] } | null
  season?: { tmdb?: number | null } | null
}

interface AniListLink {
  site?: string | null
  url?: string | null
  type?: string | null
  notes?: string | null
  isDisabled?: boolean | null
}

interface AniListPage {
  data?: {
    Page?: {
      media?: Array<{
        idMal?: number | null
        externalLinks?: Array<AniListLink | null> | null
      } | null> | null
    } | null
  }
  errors?: Array<{ message?: string }>
}

interface TmdbProviders {
  results?: Record<string, { flatrate?: Array<{ provider_name: string }> }>
}

/** GET or POST, waiting out a rate limit a couple of times. */
async function request(url: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (response.status !== 429 || attempt >= MAX_RATE_LIMIT_RETRIES) {
      return response
    }
    const retryAfter = Number(response.headers.get('retry-after'))
    await sleep(
      Math.min(retryAfter > 0 ? retryAfter * 1000 : 1000, MAX_RETRY_WAIT_MS)
    )
  }
}

async function fetchTmdbMatches(
  malIds: number[]
): Promise<Map<number, TmdbMatch>> {
  const response = await request(ANIME_LIST_URL)
  if (!response.ok) {
    throw new Error(`anime-lists answered ${response.status}`)
  }
  const wanted = new Set(malIds)
  const matches = new Map<number, TmdbMatch>()
  for (const entry of (await response.json()) as AnimeListEntry[]) {
    const malId = entry.mal_id
    if (!malId || !wanted.has(malId) || matches.has(malId)) continue
    const tv = entry.themoviedb_id?.tv
    const movie = [entry.themoviedb_id?.movie ?? []].flat()[0]
    if (tv) {
      const season = entry.season?.tmdb ?? null
      matches.set(malId, { kind: 'tv', id: tv, season })
    } else if (movie) {
      matches.set(malId, { kind: 'movie', id: movie, season: null })
    }
  }
  return matches
}

/** Streaming links by MAL ID, for the shows in batches AniList answered. */
async function fetchAniListLinks(
  malIds: number[]
): Promise<Map<number, AniListLink[]>> {
  const links = new Map<number, AniListLink[]>()
  for (let start = 0; start < malIds.length; start += ANILIST_BATCH_SIZE) {
    const batch = malIds.slice(start, start + ANILIST_BATCH_SIZE)
    try {
      const response = await request(ANILIST_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          query: `query ($ids: [Int]) {
            Page(perPage: ${ANILIST_BATCH_SIZE}) {
              media(idMal_in: $ids, type: ANIME) {
                idMal
                externalLinks { site url type notes isDisabled }
              }
            }
          }`,
          variables: { ids: batch },
        }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const page = (await response.json()) as AniListPage
      if (page.errors?.length) {
        throw new Error(page.errors[0]?.message ?? 'unknown error')
      }
      for (const malId of batch) links.set(malId, [])
      for (const media of page.data?.Page?.media ?? []) {
        if (!media?.idMal) continue
        links.set(
          media.idMal,
          (media.externalLinks ?? []).filter(
            (link): link is AniListLink =>
              link?.type === 'STREAMING' && !link.isDisabled
          )
        )
      }
    } catch (error) {
      console.warn(
        `  AniList links skipped for ${batch.length} shows: ${
          error instanceof Error ? error.message : error
        }`
      )
    }
  }
  return links
}

/** The link as https, or null when it isn't on the platform's own site. */
function usableUrl(platform: Platform, url: string | null | undefined) {
  if (!url || !URL.canParse(url)) return null
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const onSite = LINK_HOSTS[platform].some(
    (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`)
  )
  if (!onSite) return null
  parsed.protocol = 'https:'
  return parsed.href
}

/** AniList's link to the show there; one with no note (a region, "Dub") first. */
function findLink(platform: Platform, links: AniListLink[]): string | null {
  const usable = links
    .filter((link) => platformFromName(link.site ?? '') === platform)
    .map((link) => ({ link, url: usableUrl(platform, link.url) }))
    .filter(({ url }) => url !== null)
  return (usable.find(({ link }) => !link.notes) ?? usable[0])?.url ?? null
}

function toPlatformLinks(
  names: string[],
  links: AniListLink[]
): PlatformLink[] {
  const found = new Set(names.map(platformFromName))
  return PLATFORMS.filter((platform) => found.has(platform)).map(
    (platform) => ({ platform, url: findLink(platform, links) })
  )
}

/** Services whose subscription has it in Canada; null when TMDB has no such page. */
async function fetchSubscriptions(
  path: string,
  token: string
): Promise<string[] | null> {
  const response = await request(`${TMDB_API}${path}/watch/providers`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  })
  if (response.status === 404) return null
  if (!response.ok) {
    throw new Error(`TMDB answered ${response.status} for ${path}`)
  }
  const { results } = (await response.json()) as TmdbProviders
  return (results?.[COUNTRY]?.flatrate ?? []).map((item) => item.provider_name)
}

/** The season's services, or the whole series' when the season has none. */
async function fetchTmdbServices(
  match: TmdbMatch,
  token: string
): Promise<string[]> {
  const title = `/${match.kind}/${match.id}`
  if (match.season !== null) {
    const season = await fetchSubscriptions(
      `${title}/season/${match.season}`,
      token
    )
    if (season?.length) return season
  }
  return (await fetchSubscriptions(title, token)) ?? []
}

async function lookUpShow(
  match: TmdbMatch | undefined,
  links: AniListLink[],
  token: string,
  now: Date
): Promise<ShowPlatforms> {
  const names = match
    ? await fetchTmdbServices(match, token)
    : links.map((link) => link.site ?? '')
  return {
    platforms: toPlatformLinks(names, links),
    tmdbUrl: match
      ? `${TMDB_SITE}/${match.kind}/${match.id}/watch?locale=${COUNTRY}`
      : null,
    checkedAt: now.toISOString(),
  }
}

/** Every show on the four lists, or null when MAL didn't answer. */
async function listMalIds(
  shows: Show[],
  state: StateFile
): Promise<number[] | null> {
  const ids = new Set<number>()
  const held = (state.meta?.onHold?.entries ?? []).map((entry) => entry.show)
  for (const { malId } of [...shows, ...held]) {
    if (malId) ids.add(malId)
  }
  for (const status of ['plan_to_watch', 'completed']) {
    const list = await fetchUserAnimeList(status)
    if (list.status !== 'ok') return null
    for (const entry of list.entries) ids.add(entry.malId)
  }
  return [...ids]
}

function isStale(entry: ShowPlatforms | undefined, now: Date): boolean {
  const checkedMs = Date.parse(entry?.checkedAt ?? '')
  return Number.isNaN(checkedMs) || now.getTime() - checkedMs >= RECHECK_MS
}

/**
 * Looks up shows with no platforms saved yet, and any last checked a week
 * ago, and drops shows no longer on a list. A show whose lookup fails keeps
 * what it had and is tried again the next day.
 */
export async function syncPlatforms({
  shows,
  state,
  platforms,
  now,
  dryRun = false,
  token = process.env.TMDB_READ_TOKEN,
}: {
  shows: Show[]
  state: StateFile
  /** platforms.json, updated in place. */
  platforms: PlatformsFile
  now: Date
  dryRun?: boolean
  token?: string
}): Promise<{ changed: boolean; reasons: string[] }> {
  if (dryRun) return { changed: false, reasons: [] }

  // Counts as today's check however it goes, so a missing token or an outage
  // doesn't make every cron tick run the full check.
  state.meta = { ...state.meta, platformsCheckedAt: now.toISOString() }
  const done = (reason: string) => ({ changed: true, reasons: [reason] })

  if (!token) {
    console.log('  TMDB_READ_TOKEN not set; skipping platforms')
    return done('platforms skipped (no TMDB token)')
  }
  const malIds = await listMalIds(shows, state)
  if (!malIds) {
    console.warn('  MAL lists unavailable; skipping platforms until tomorrow')
    return done('platforms skipped (MAL unavailable)')
  }

  const onList = new Set(malIds.map(String))
  for (const id of Object.keys(platforms.shows)) {
    if (!onList.has(id)) delete platforms.shows[id]
  }

  const due = malIds.filter((id) => isStale(platforms.shows[id], now))
  if (due.length === 0) return done('platforms check')

  let matches: Map<number, TmdbMatch>
  try {
    matches = await fetchTmdbMatches(due)
  } catch (error) {
    console.warn(
      `  Platforms skipped until tomorrow: ${
        error instanceof Error ? error.message : error
      }`
    )
    return done('platforms skipped (anime-lists unavailable)')
  }
  const links = await fetchAniListLinks(due)

  let updated = 0
  const answered = due.filter((id) => links.has(id))
  for (let start = 0; start < answered.length; start += TMDB_CONCURRENCY) {
    await Promise.all(
      answered.slice(start, start + TMDB_CONCURRENCY).map(async (id) => {
        try {
          platforms.shows[id] = await lookUpShow(
            matches.get(id),
            links.get(id) ?? [],
            token,
            now
          )
          updated += 1
        } catch (error) {
          console.warn(
            `  Platforms failed for MAL ${id}: ${
              error instanceof Error ? error.message : error
            }`
          )
        }
      })
    )
  }
  console.log(`  Platforms updated for ${updated} of ${due.length} shows`)
  return done(`platforms updated for ${updated} shows`)
}
