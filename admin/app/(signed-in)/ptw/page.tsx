'use client'

import { useMemo, useRef, useState } from 'react'
import {
  AnimeFacts,
  AnimeLoadingNote,
  AnimeSheet,
  type AnimeFact,
} from '@/app/components/AnimeSheet'
import { ListGroup } from '@/app/components/ListGroup'
import {
  ListRow,
  ListRowCount,
  ListRowMetaText,
} from '@/app/components/ListRow'
import { MoveToWatchingSheet } from '@/app/components/MoveToWatchingSheet'
import { PlatformFilter } from '@/app/components/PlatformFilter'
import { SegmentedControl } from '@/app/components/SegmentedControl'
import { SheetActions, SheetSection } from '@/app/components/Sheet'
import { useCachedResource } from '@/app/components/useCachedResource'
import { useHashScrollHighlight } from '@/app/components/useHashScrollHighlight'
import { apiErrorMessage, apiFetch } from '@/lib/api-fetch'
import { cacheKeys, withoutPtwEntry } from '@/lib/client-cache'
import { malIdFromElementId } from '@/lib/hash-highlight'
import { sortByPremiereDate } from '@/lib/premiere-date'
import { matchSearchQuery } from '@/lib/search'
import { searchIndex } from '@/lib/search-index-store'
import { PtwListSkeleton } from '@/app/components/ListSkeleton'
import { useToast } from '@/app/components/Toast'
import { PlatformsSection } from '@/app/components/Platforms'
import { useAniListMedia } from '@/app/components/useAniListMedia'
import { usePlatforms } from '@/app/components/usePlatforms'
import {
  filterByPlatform,
  PLATFORM_LABELS,
  platformsAmong,
} from '@/lib/platforms'
import type { Platform, ShowPlatforms } from '@shared/platforms'
import {
  cleanSynopsis,
  formatAirDates,
  formatBroadcast,
  formatCount,
  formatEpisodes,
  formatMalDate,
  formatRating,
  formatSeason,
  formatSource,
} from '@/lib/anime-format'
import type {
  PlanToWatchSnapshot,
  PlanToWatchSnapshotEntry,
} from '@shared/types'
import type { PtwDetails, PtwDetailsList, ShowFormValues } from '@/lib/types'
import { formatUpdatedAgo } from '@/lib/time'
import { startWatching } from '@/lib/list-moves'
import { FieldDescription } from '@/components/ui/field'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'

async function fetchPtwSnapshot(): Promise<PlanToWatchSnapshot | null> {
  const data = await apiFetch<{ planToWatch?: PlanToWatchSnapshot | null }>(
    '/api/ptw',
    { errorMessage: 'Failed to load plan-to-watch list' }
  )
  return data.planToWatch ?? null
}

async function fetchPtwDetails(): Promise<PtwDetailsList> {
  const errorMessage = 'Failed to load plan-to-watch details'
  const data = await apiFetch<{ details?: PtwDetailsList }>(
    '/api/ptw/details',
    { errorMessage }
  )
  if (!data.details) {
    throw new Error(errorMessage)
  }
  return data.details
}

function needsEnglishTitles(snapshot: PlanToWatchSnapshot | null): boolean {
  return (
    (snapshot?.entries?.length ?? 0) > 0 &&
    !snapshot?.entries.some((entry) => entry.titleEnglish?.trim())
  )
}

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  )
}

type PtwSectionKind = 'airing' | 'upcoming' | 'aired'

function formatTrailingMeta(
  entry: PlanToWatchSnapshotEntry,
  kind: PtwSectionKind
): string {
  const parts: string[] = []

  const startDate = formatMalDate(entry.startDate)
  if (startDate) {
    parts.push(startDate)
  }

  if (kind !== 'upcoming' && entry.numEpisodes) {
    parts.push(`${entry.numEpisodes} ep`)
  }

  return parts.join(' · ')
}

const AIRED_LABELS: Record<PtwSectionKind, string> = {
  airing: 'Airing',
  upcoming: 'Premieres',
  aired: 'Aired',
}

const SECTION_TITLES: Record<PtwSectionKind, string> = {
  airing: 'Airing',
  upcoming: 'Not yet aired',
  aired: 'Aired',
}

type PtwSort = 'start' | 'score' | 'title'

const SORT_LABELS: Record<PtwSort, string> = {
  start: 'Start date',
  score: 'Score',
  title: 'Title',
}

const SORTS = Object.keys(SORT_LABELS) as PtwSort[]

function compareTitles(
  a: PlanToWatchSnapshotEntry,
  b: PlanToWatchSnapshotEntry
): number {
  return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
}

function sortSection(
  entries: PlanToWatchSnapshotEntry[],
  kind: PtwSectionKind,
  sort: PtwSort,
  detailsById: Map<number, PtwDetails>
): PlanToWatchSnapshotEntry[] {
  if (sort === 'title') {
    return [...entries].sort(compareTitles)
  }
  if (sort === 'score') {
    const score = (entry: PlanToWatchSnapshotEntry) =>
      detailsById.get(entry.malId)?.meanScore ?? -1
    return [...entries].sort(
      (a, b) => score(b) - score(a) || compareTitles(a, b)
    )
  }
  return kind === 'upcoming'
    ? sortByPremiereDate(entries, startOfUtcDay(new Date()))
    : entries
}

/** Title, English title, or (once details load) a studio or genre. */
function matchesFilter(
  entry: PlanToWatchSnapshotEntry,
  details: PtwDetails | undefined,
  query: string
): boolean {
  return (
    matchSearchQuery(query, entry) ||
    [...(details?.studios ?? []), ...(details?.genres ?? [])].some((name) =>
      matchSearchQuery(query, { title: name })
    )
  )
}

// A Plan to watch show in its sheet: Move to Watching, then MAL's details.
function PtwSheet({
  entry,
  kind,
  details,
  producers,
  fullCoverUrl,
  platforms,
  platformsLoaded,
  detailsLoading,
  onMove,
  onClose,
}: {
  entry: PlanToWatchSnapshotEntry
  kind: PtwSectionKind
  details: PtwDetails | undefined
  /** From AniList; empty until it answers. */
  producers: string[]
  fullCoverUrl: string | null | undefined
  /** The platforms the checker found; null when not looked up. */
  platforms: ShowPlatforms | null
  platformsLoaded: boolean
  detailsLoading: boolean
  onMove: () => void
  onClose: () => void
}) {
  const airDates = details
    ? formatAirDates(details.startDate, details.endDate)
    : formatMalDate(entry.startDate)
  const season = details ? formatSeason(details.season) : null
  const added = details ? formatMalDate(details.addedAt) : null

  const facts: AnimeFact[] = [
    [
      'MAL score',
      details?.meanScore
        ? `${details.meanScore.toFixed(2)}${
            details.rank ? ` · ranked #${formatCount(details.rank)}` : ''
          }`
        : null,
    ],
    [
      'Popularity',
      details?.popularity
        ? `#${formatCount(details.popularity)}${
            details.numListUsers
              ? ` · ${formatCount(details.numListUsers)} members`
              : ''
          }`
        : null,
    ],
    [
      'Format',
      details
        ? formatEpisodes(details)
        : entry.numEpisodes
          ? `${entry.numEpisodes} ep`
          : null,
    ],
    [
      AIRED_LABELS[kind],
      airDates && season ? `${airDates} (${season})` : (airDates ?? season),
    ],
    [
      'Broadcast',
      kind === 'aired'
        ? null
        : formatBroadcast(details?.broadcast ?? entry.broadcast),
    ],
    ['Source', details ? formatSource(details.source) : null],
    ['Rating', details ? formatRating(details.rating) : null],
    ['Studio', details?.studios.join(', ') || null],
    ['Producers', producers.join(', ') || null],
    ['Genres', details?.genres.join(', ') || null],
    ['Added', added ? `~${added} (last MAL update)` : null],
  ]

  return (
    <AnimeSheet
      title={entry.title}
      titleEnglish={entry.titleEnglish}
      coverUrl={details?.coverUrl ?? entry.coverUrl}
      fullCoverUrl={fullCoverUrl}
      meta={formatTrailingMeta(entry, kind) || SECTION_TITLES[kind]}
      onClose={onClose}
    >
      <SheetSection title="Manage">
        <SheetActions>
          <Button type="button" onClick={onMove}>
            Move to Watching
          </Button>
        </SheetActions>
      </SheetSection>
      <PlatformsSection found={platforms} loaded={platformsLoaded} />
      <SheetSection title="About">
        <AnimeFacts
          malId={entry.malId}
          title={entry.title}
          facts={facts}
          synopsis={cleanSynopsis(details?.synopsis ?? null)}
          footer={
            !details && detailsLoading ? (
              <AnimeLoadingNote>Loading details from MAL…</AnimeLoadingNote>
            ) : null
          }
        />
      </SheetSection>
    </AnimeSheet>
  )
}

export default function PlanToWatchPage() {
  const toast = useToast()
  const autoEnglishRefreshStarted = useRef(false)
  const ptw = useCachedResource({
    cacheKey: cacheKeys.ptw,
    fetch: fetchPtwSnapshot,
    isUsable: (cached: PlanToWatchSnapshot) => Boolean(cached.entries?.length),
    onLoad: (next) => {
      if (needsEnglishTitles(next) && !autoEnglishRefreshStarted.current) {
        autoEnglishRefreshStarted.current = true
        void refreshSnapshot(true)
      }
    },
  })
  const ptwDetails = useCachedResource({
    cacheKey: cacheKeys.ptwDetails,
    fetch: fetchPtwDetails,
    isUsable: (cached: PtwDetailsList) => Boolean(cached.details?.length),
    onError: (error) => {
      console.warn('Plan-to-watch details unavailable:', error)
    },
  })
  const snapshot = ptw.data
  const loading = ptw.loading
  const details = ptwDetails.data
  const detailsLoading = ptwDetails.loading
  const [refreshing, setRefreshing] = useState(false)
  const [watchEntry, setWatchEntry] = useState<PlanToWatchSnapshotEntry | null>(
    null
  )
  const [moving, setMoving] = useState(false)
  const [openId, setOpenId] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<PtwSort>('start')
  const [chosenPlatform, setChosenPlatform] = useState<Platform | null>(null)
  const platforms = usePlatforms()

  // Open the show a search result links to.
  useHashScrollHighlight((elementId) => {
    const malId = malIdFromElementId(elementId)
    if (malId !== null) {
      setOpenId(malId)
    }
  })

  const detailsById = useMemo(
    () => new Map((details?.details ?? []).map((item) => [item.malId, item])),
    [details]
  )

  const allEntries = useMemo(() => snapshot?.entries ?? [], [snapshot])
  const aniList = useAniListMedia(allEntries.map((entry) => entry.malId))
  const platformChoices = useMemo(
    () =>
      platformsAmong(
        platforms.shows,
        allEntries.map((entry) => entry.malId)
      ),
    [platforms.shows, allEntries]
  )
  // A choice no show is on any more (after a refresh) no longer filters.
  const platform =
    chosenPlatform && platformChoices.includes(chosenPlatform)
      ? chosenPlatform
      : null
  const filtering = query.trim() !== '' || platform !== null
  const sections = useMemo(() => {
    const onPlatform = filterByPlatform(allEntries, platforms.shows, platform)
    const entries = query.trim()
      ? onPlatform.filter((entry) =>
          matchesFilter(entry, detailsById.get(entry.malId), query.trim())
        )
      : onPlatform
    const section = (kind: PtwSectionKind, status: string) => ({
      kind,
      entries: sortSection(
        entries.filter((entry) => entry.status === status),
        kind,
        sort,
        detailsById
      ),
    })
    return [
      section('airing', 'currently_airing'),
      section('upcoming', 'not_yet_aired'),
      section('aired', 'finished_airing'),
    ].filter((group) => group.entries.length > 0)
  }, [allEntries, detailsById, platforms.shows, platform, query, sort])

  const open = useMemo(() => {
    for (const section of sections) {
      const entry = section.entries.find((item) => item.malId === openId)
      if (entry) {
        return { entry, kind: section.kind }
      }
    }
    const entry = allEntries.find((item) => item.malId === openId)
    return entry ? { entry, kind: 'aired' as PtwSectionKind } : null
  }, [sections, allEntries, openId])

  async function refreshSnapshot(silent = false) {
    setRefreshing(true)

    try {
      const data = await apiFetch<{
        planToWatch?: PlanToWatchSnapshot
        details?: PtwDetailsList
      }>('/api/ptw', {
        method: 'POST',
        errorMessage: 'Failed to refresh plan-to-watch list',
      })

      if (data.details) {
        ptwDetails.set(data.details)
      }

      ptw.set(data.planToWatch ?? null)
      searchIndex.invalidate()
      if (!silent) {
        toast.success('Refreshed from MyAnimeList.')
      }
    } catch (error) {
      if (!silent) {
        toast.error(
          apiErrorMessage(error, 'Failed to refresh plan-to-watch list')
        )
      }
    } finally {
      setRefreshing(false)
    }
  }

  async function moveToWatching(values: ShowFormValues) {
    const entry = watchEntry
    if (!entry) {
      return
    }

    setMoving(true)

    try {
      const { message } = await startWatching(entry, values)
      ptw.update((current) => withoutPtwEntry(current, entry.malId))
      setWatchEntry(null)
      toast.success(message)
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to move show to watching'))
    } finally {
      setMoving(false)
    }
  }

  const hasEntries = allEntries.length > 0

  return (
    <>
      <main className="page-column">
        <div className="mb-5 flex min-w-0 items-start justify-between gap-4">
          <div>
            <h1>Plan to watch</h1>
            <p className="mt-[0.35rem] text-[0.88rem] text-(--text-secondary)">
              MyAnimeList plan-to-watch list grouped by airing status. Tap a
              show for details.
            </p>
          </div>
          <Button
            variant="outline"
            type="button"
            onClick={() => {
              void refreshSnapshot(false)
            }}
            disabled={loading || refreshing}
          >
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </Button>
        </div>

        {loading ? (
          <PtwListSkeleton />
        ) : !hasEntries ? (
          <Card className="px-0 py-6 text-center text-(--muted)">
            {snapshot?.updatedAt
              ? 'No plan-to-watch entries in the saved snapshot.'
              : 'No snapshot yet. Refresh from MyAnimeList to load your list.'}
          </Card>
        ) : (
          <div className="grid gap-[0.85rem]">
            <div className="grid gap-[0.85rem]">
              <Input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Filter by title, studio, or genre"
                aria-label="Filter plan to watch"
              />
              <SegmentedControl
                ariaLabel="Sort by"
                value={sort}
                options={SORTS.map((option) => ({
                  value: option,
                  label: SORT_LABELS[option],
                }))}
                onChange={setSort}
              />
              {platformChoices.length > 0 ? (
                <PlatformFilter
                  value={platform}
                  platforms={platformChoices}
                  onChange={setChosenPlatform}
                />
              ) : null}
            </div>

            {sections.length === 0 ? (
              <Card className="px-0 py-6 text-center text-(--muted)">
                No shows match “{query}”
                {platform ? ` on ${PLATFORM_LABELS[platform]}` : ''}.
              </Card>
            ) : (
              sections.map((section, index) => (
                <ListGroup
                  key={section.kind}
                  title={SECTION_TITLES[section.kind]}
                  count={section.entries.length}
                  defaultOpen={index === 0}
                  forceOpen={filtering}
                >
                  {section.entries.map((entry) => {
                    const meanScore = detailsById.get(entry.malId)?.meanScore
                    return (
                      <ListRow
                        key={entry.malId}
                        id={`show-${entry.malId}`}
                        title={entry.title}
                        titleEnglish={entry.titleEnglish}
                        bannerUrl={aniList(entry.malId)?.bannerUrl}
                        coverUrl={entry.coverUrl}
                        platforms={platforms.shows[entry.malId]?.platforms.map(
                          (item) => item.platform
                        )}
                        meta={
                          <ListRowMetaText>
                            {formatTrailingMeta(entry, section.kind)}
                          </ListRowMetaText>
                        }
                        trailing={
                          meanScore ? (
                            <ListRowCount>{meanScore.toFixed(2)}</ListRowCount>
                          ) : null
                        }
                        onOpen={() => setOpenId(entry.malId)}
                      />
                    )
                  })}
                </ListGroup>
              ))
            )}
          </div>
        )}

        {snapshot?.updatedAt ? (
          <FieldDescription>
            {formatUpdatedAgo(snapshot.updatedAt)}
          </FieldDescription>
        ) : null}
      </main>

      {open && !watchEntry ? (
        <PtwSheet
          entry={open.entry}
          kind={open.kind}
          details={detailsById.get(open.entry.malId)}
          producers={aniList(open.entry.malId)?.producers ?? []}
          fullCoverUrl={aniList(open.entry.malId)?.fullCoverUrl}
          platforms={platforms.shows[open.entry.malId] ?? null}
          platformsLoaded={platforms.loaded}
          detailsLoading={detailsLoading}
          onMove={() => setWatchEntry(open.entry)}
          onClose={() => setOpenId(null)}
        />
      ) : null}

      {watchEntry ? (
        <MoveToWatchingSheet
          entry={watchEntry}
          platforms={platforms.shows[watchEntry.malId] ?? null}
          submitting={moving}
          onClose={() => setWatchEntry(null)}
          onSubmit={(values) => void moveToWatching(values)}
        />
      ) : null}
    </>
  )
}
