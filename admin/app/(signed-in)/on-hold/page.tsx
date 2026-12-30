'use client'

import { useState } from 'react'
import Link from 'next/link'
import { AnimeFacts, AnimeSheet } from '@/app/components/AnimeSheet'
import { ShowList } from '@/app/components/ListGroup'
import { ListRow, ListRowMetaText } from '@/app/components/ListRow'
import { SheetActions, SheetSection } from '@/app/components/Sheet'
import { useCachedResource } from '@/app/components/useCachedResource'
import { useHashScrollHighlight } from '@/app/components/useHashScrollHighlight'
import { PtwListSkeleton } from '@/app/components/ListSkeleton'
import { useToast } from '@/app/components/Toast'
import { useConfirm } from '@/app/components/Confirm'
import { PlatformsSection } from '@/app/components/Platforms'
import { useAniListMedia } from '@/app/components/useAniListMedia'
import { usePlatforms } from '@/app/components/usePlatforms'
import { listPlatforms } from '@/lib/platforms'
import type { ShowPlatforms } from '@shared/platforms'
import { apiErrorMessage, apiFetch } from '@/lib/api-fetch'
import { formatReturn } from '@/lib/awaiting-return'
import { cacheKeys, withoutOnHoldEntry } from '@/lib/client-cache'
import { restore } from '@/lib/list-moves'
import type {
  OnHoldSnapshot,
  OnHoldSnapshotEntry,
  ReturnAnnouncement,
} from '@shared/types'
import {
  formatEasternDateTime,
  formatShortDate,
  formatUpdatedAgo,
} from '@/lib/time'
import { providerDotClass } from '@/lib/watching'
import { getShowWatchUrl } from '@shared/shows'
import { Field, FieldDescription } from '@/components/ui/field'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const PROVIDER_LABELS = {
  crunchyroll: 'Crunchyroll',
  netflix: 'Netflix',
  disney: 'Disney+',
} as const

// An On hold show in its sheet: Move back to Watching, then what it was set
// up with.
function OnHoldSheet({
  entry,
  announcement,
  coverUrl,
  fullCoverUrl,
  platforms,
  platformsLoaded,
  restoring,
  savingReturn,
  onRestore,
  onSetAwaitingReturn,
  onClose,
}: {
  entry: OnHoldSnapshotEntry
  announcement: ReturnAnnouncement | null
  coverUrl: string | null
  fullCoverUrl: string | null | undefined
  /** The platforms the checker found; null when not looked up. */
  platforms: ShowPlatforms | null
  platformsLoaded: boolean
  restoring: boolean
  savingReturn: boolean
  onRestore: () => void
  onSetAwaitingReturn: (
    awaiting: boolean,
    officialNewsUrl: string
  ) => Promise<void>
  onClose: () => void
}) {
  const { show } = entry
  const awaiting = Boolean(entry.awaitingReturn)
  const savedUrl = entry.awaitingReturn?.officialNewsUrl ?? ''
  const [newsUrl, setNewsUrl] = useState(savedUrl)
  const provider = show.provider ?? 'crunchyroll'
  const { schedule } = show
  return (
    <AnimeSheet
      title={show.title || show.id}
      titleEnglish={show.titleEnglish}
      coverUrl={coverUrl}
      fullCoverUrl={fullCoverUrl}
      meta={formatHeldMeta(entry, announcement)}
      onClose={onClose}
    >
      <SheetSection title="Manage">
        <FieldDescription>
          Moving it back resumes episode checks and Discord alerts, and marks it
          watching on MyAnimeList.
        </FieldDescription>
        <SheetActions>
          <Button type="button" disabled={restoring} onClick={onRestore}>
            {restoring ? 'Saving…' : 'Move back to Watching'}
          </Button>
          <Button asChild variant="outline">
            <a
              href={getShowWatchUrl(show)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Watch on {PROVIDER_LABELS[provider]}
            </a>
          </Button>
        </SheetActions>
      </SheetSection>
      <PlatformsSection
        found={platforms}
        loaded={platformsLoaded}
        own={{ provider, url: getShowWatchUrl(show) }}
      />
      <SheetSection title="Return">
        <FieldDescription>
          {awaiting
            ? announcement
              ? `${formatReturn(announcement)}.`
              : 'Awaiting return: its news is read daily, and Discord is alerted when a return is announced.'
            : 'Mark it awaiting return when the show itself has stopped airing: its news is read daily for when it comes back.'}
          {announcement?.sourceUrl ? (
            <>
              {' '}
              <a
                href={announcement.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Source
              </a>
            </>
          ) : null}
        </FieldDescription>
        <Field>
          <Label htmlFor={`return-news-${show.id}`}>Official news URL</Label>
          <Input
            id={`return-news-${show.id}`}
            type="url"
            value={newsUrl}
            onChange={(event) => setNewsUrl(event.target.value)}
            placeholder="https://example-anime.jp/news/"
          />
          <FieldDescription>
            Optional. Anime News Network is always read; set the show&apos;s TV
            anime news page to read it too.
          </FieldDescription>
        </Field>
        <SheetActions>
          {awaiting ? (
            <>
              <Button
                type="button"
                disabled={savingReturn || newsUrl.trim() === savedUrl}
                onClick={() => void onSetAwaitingReturn(true, newsUrl)}
              >
                {savingReturn ? 'Saving…' : 'Save URL'}
              </Button>
              <Button
                variant="outline"
                type="button"
                disabled={savingReturn}
                onClick={() => void onSetAwaitingReturn(false, newsUrl)}
              >
                Stop checking
              </Button>
            </>
          ) : (
            <Button
              type="button"
              disabled={savingReturn}
              onClick={() => void onSetAwaitingReturn(true, newsUrl)}
            >
              {savingReturn ? 'Saving…' : 'Mark awaiting return'}
            </Button>
          )}
        </SheetActions>
      </SheetSection>
      {show.malId ? (
        <SheetSection title="Setup">
          <AnimeFacts
            malId={show.malId}
            title={show.title}
            facts={[
              ['Provider', PROVIDER_LABELS[provider]],
              ['First drop', formatEasternDateTime(schedule.startAt)],
              [
                'Episodes',
                schedule.mode === 'finite' && schedule.episodeCount
                  ? `${schedule.episodeCount} from ep ${schedule.startEpisode}`
                  : 'Ongoing',
              ],
              [
                'Breaks',
                schedule.breaks?.length
                  ? schedule.breaks
                      .map(
                        (entry) =>
                          `${entry.weeks}w after ep ${entry.afterEpisode}`
                      )
                      .join(', ')
                  : null,
              ],
            ]}
          />
        </SheetSection>
      ) : null}
    </AnimeSheet>
  )
}

// The snapshot plus what the checker last read about each return; a cached
// copy from before return checks has none.
type OnHoldView = OnHoldSnapshot & {
  returnAnnouncements?: Record<string, ReturnAnnouncement>
}

async function fetchOnHold(): Promise<OnHoldView | null> {
  const data = await apiFetch<{
    onHold?: OnHoldSnapshot | null
    returnAnnouncements?: Record<string, ReturnAnnouncement>
  }>('/api/on-hold', { errorMessage: 'Failed to load on-hold list' })
  return data.onHold
    ? { ...data.onHold, returnAnnouncements: data.returnAnnouncements ?? {} }
    : null
}

function formatHeldMeta(
  entry: OnHoldSnapshotEntry,
  announcement: ReturnAnnouncement | null = null
): string {
  const parts: string[] = []
  if (announcement && entry.awaitingReturn) {
    parts.push(formatReturn(announcement))
  } else if (entry.awaitingReturn) {
    parts.push('Awaiting return')
  }
  const held = formatShortDate(entry.heldAt)
  if (held) {
    parts.push(`On hold since ${held}`)
  }
  if (
    entry.show.schedule.mode === 'finite' &&
    entry.show.schedule.episodeCount
  ) {
    parts.push(`${entry.show.schedule.episodeCount} ep`)
  }
  return parts.join(' · ')
}

export default function OnHoldPage() {
  const toast = useToast()
  const platforms = usePlatforms()
  const confirm = useConfirm()
  const [openId, setOpenId] = useState<string | null>(null)
  // Open the show a search result links to.
  useHashScrollHighlight((elementId) => {
    if (elementId.startsWith('show-')) {
      setOpenId(elementId.slice('show-'.length))
    }
  })
  const onHold = useCachedResource({
    cacheKey: cacheKeys.onHold,
    fetch: fetchOnHold,
    isUsable: (cached: OnHoldView) => Boolean(cached.entries?.length),
  })
  const snapshot = onHold.data
  const loading = onHold.loading
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const [savingReturnId, setSavingReturnId] = useState<string | null>(null)
  const announcementFor = (entry: OnHoldSnapshotEntry) =>
    snapshot?.returnAnnouncements?.[entry.show.id] ?? null

  async function setAwaitingReturn(
    entry: OnHoldSnapshotEntry,
    awaiting: boolean,
    officialNewsUrl: string
  ) {
    const showId = entry.show.id
    setSavingReturnId(showId)
    try {
      const data = await apiFetch<{ entry?: OnHoldSnapshotEntry }>(
        '/api/on-hold',
        {
          method: 'PATCH',
          json: { showId, awaitingReturn: awaiting, officialNewsUrl },
          errorMessage: 'Failed to save',
        }
      )
      const saved = data.entry
      if (saved) {
        onHold.update((current) => ({
          ...current,
          entries: current.entries.map((item) =>
            item.show.id === showId ? saved : item
          ),
        }))
      }
      toast.success(
        awaiting
          ? 'Awaiting return. Its news is being read now, then daily.'
          : 'No longer checked for its return.'
      )
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to save'))
    } finally {
      setSavingReturnId(null)
    }
  }

  async function restoreToWatching(entry: OnHoldSnapshotEntry) {
    const showId = entry.show.id
    const label = entry.show.title || showId

    if (
      !(await confirm({
        title: `Move "${label}" back to watching?`,
        description:
          'It will be tracked again and marked watching on MyAnimeList.',
        confirmLabel: 'Move to watching',
      }))
    ) {
      return
    }

    setRestoringId(showId)

    try {
      const { message } = await restore(showId)
      onHold.update((current) => withoutOnHoldEntry(current, showId))
      toast.success(message)
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to restore to watching'))
    } finally {
      setRestoringId(null)
    }
  }

  const entries = snapshot?.entries ?? []
  const openEntry = entries.find((entry) => entry.show.id === openId)
  const aniList = useAniListMedia(
    entries.map((entry) => entry.show.malId ?? 0).filter(Boolean)
  )

  return (
    <main className="page-column">
      <div className="mb-5 min-w-0">
        <h1>On hold</h1>
        <p className="mt-[0.35rem] text-[0.88rem] text-(--text-secondary)">
          Shows taken out of Watching. They aren’t checked for episodes until
          you move them back; shows awaiting return are checked daily for news
          of when they come back.
        </p>
      </div>

      {loading ? (
        <PtwListSkeleton />
      ) : entries.length === 0 ? (
        <Card className="px-0 py-6 text-center text-(--muted)">
          No shows on hold. Put a show on hold from{' '}
          <Link href="/">Watching</Link>.
        </Card>
      ) : (
        <ShowList>
          {entries.map((entry) => (
            <ListRow
              key={entry.show.id}
              id={`show-${entry.show.id}`}
              title={entry.show.title || entry.show.id}
              titleEnglish={entry.show.titleEnglish}
              providerClass={providerDotClass(
                entry.show.provider ?? 'crunchyroll'
              )}
              bannerUrl={aniList(entry.show.malId)?.bannerUrl}
              coverUrl={aniList(entry.show.malId)?.coverUrl}
              meta={
                <ListRowMetaText>
                  {formatHeldMeta(entry, announcementFor(entry))}
                </ListRowMetaText>
              }
              platforms={
                platforms.loaded
                  ? listPlatforms(
                      platforms.shows[entry.show.malId ?? 0] ?? null,
                      {
                        provider: entry.show.provider ?? 'crunchyroll',
                        url: null,
                      }
                    ).map((item) => item.platform)
                  : []
              }
              onOpen={() => setOpenId(entry.show.id)}
            />
          ))}
        </ShowList>
      )}

      {snapshot?.updatedAt ? (
        <FieldDescription>
          {formatUpdatedAgo(snapshot.updatedAt)}
        </FieldDescription>
      ) : null}

      {openEntry ? (
        <OnHoldSheet
          key={openEntry.show.id}
          entry={openEntry}
          announcement={announcementFor(openEntry)}
          coverUrl={aniList(openEntry.show.malId)?.coverUrl ?? null}
          fullCoverUrl={aniList(openEntry.show.malId)?.fullCoverUrl}
          platforms={platforms.shows[openEntry.show.malId ?? 0] ?? null}
          platformsLoaded={platforms.loaded}
          restoring={restoringId === openEntry.show.id}
          savingReturn={savingReturnId === openEntry.show.id}
          onSetAwaitingReturn={(awaiting, url) =>
            setAwaitingReturn(openEntry, awaiting, url)
          }
          onRestore={() => void restoreToWatching(openEntry)}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </main>
  )
}
