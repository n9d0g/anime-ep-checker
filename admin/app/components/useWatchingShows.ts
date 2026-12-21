'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useToast } from '@/app/components/Toast'
import { useConfirm } from '@/app/components/Confirm'
import { ApiError, apiErrorMessage, apiFetch } from '@/lib/api-fetch'
import {
  cacheKeys,
  readJsonCache,
  replaceBootstrapShow,
  updateJsonCache,
  withoutBootstrapShow,
  writeJsonCache,
  type BootstrapCache,
} from '@/lib/client-cache'
import { getAnnouncedBreakSuggestion } from '@/lib/announced-break'
import { syncAppBadge } from '@/lib/app-badge-client'
import type { ReturningShow } from '@/lib/awaiting-return'
import { describeBreak, getBreakAfterEpisode } from '@/lib/schedule-break'
import { getAniListGapWeeks } from '@shared/schedule'
import { searchIndex } from '@/lib/search-index-store'
import { emptyShowForm, showToForm } from '@/lib/show-form'
import { formatEasternDateTime } from '@/lib/time'
import type { PlanToWatchSnapshotEntry, Show } from '@shared/types'
import type { ShowFormValues, ShowStateSummary } from '@/lib/types'
import {
  buildShowViewModel,
  formScheduleToSchedule,
  newShowRow,
  orderRowsBySavedNextDrop,
  replaceShowInRows,
  serializeShows,
  showRowKey,
  showRowValues,
  toShowRows,
  type ShowRow,
  type ShowViewModel,
} from '@/lib/watching'

const AUTO_REFRESH_MS = 15 * 60 * 1000
const FOCUS_REFRESH_MIN_INTERVAL_MS = 60 * 1000

type WatchedResult = {
  watchedByShowId: Record<string, number | null>
  malDown: boolean
} | null

export type ShowStates = Record<string, ShowStateSummary>

export interface DisplayRow {
  row: ShowRow
  index: number
  liveState: ShowStateSummary | undefined
  view: ShowViewModel
}

// Bootstrap/state responses never include MAL watched counts, so carry the
// last known values forward instead of resetting badges to grey.
function withKnownWatched(
  incoming: ShowStates,
  current: ShowStates
): ShowStates {
  const next: ShowStates = {}
  for (const [showId, state] of Object.entries(incoming)) {
    next[showId] = {
      ...state,
      watchedEpisode:
        state.watchedEpisode ?? current[showId]?.watchedEpisode ?? null,
    }
  }
  return next
}

async function fetchWatched(): Promise<WatchedResult> {
  try {
    const data = await apiFetch<{
      watchedByShowId?: Record<string, number | null>
      malDown?: boolean
    }>('/api/mal/watched', { errorMessage: 'Failed to load MAL progress' })
    return data.watchedByShowId
      ? {
          watchedByShowId: data.watchedByShowId,
          malDown: Boolean(data.malDown),
        }
      : null
  } catch {
    // Watched counts are optional for the first paint.
    return null
  }
}

// The Watching list: shows from shows.json (the edited copy and the saved
// one), their live episode state, loading/refresh and saving.
export function useWatchingShows(options: {
  // Silent refreshes wait while an episode change is still being saved.
  isEpisodeSavePending: () => boolean
}) {
  const toast = useToast()
  const confirm = useConfirm()
  const [rows, setRows] = useState<ShowRow[]>([])
  // The rows as last loaded or saved; null until the first load.
  const [savedRows, setSavedRows] = useState<ShowRow[] | null>(null)
  const [showStates, setShowStates] = useState<ShowStates>({})
  const [airingPlanToWatch, setAiringPlanToWatch] = useState<
    PlanToWatchSnapshotEntry[]
  >([])
  const [returningShows, setReturningShows] = useState<ReturningShow[]>([])
  const [loading, setLoading] = useState(true)
  // The row whose Setup is being saved, if any.
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [malDown, setMalDown] = useState(false)
  // Set once MAL progress has loaded fresh this session (not from the cache),
  // so the App badge is never set from stale counts.
  const [watchedFresh, setWatchedFresh] = useState(false)
  const baseline = useMemo(
    () => (savedRows ? serializeShows(showRowValues(savedRows)) : ''),
    [savedRows]
  )
  const rowsRef = useRef(rows)
  const baselineRef = useRef(baseline)
  const savingRef = useRef(savingKey !== null)
  const optionsRef = useRef(options)
  const loadInFlightRef = useRef(false)
  const lastFetchAtRef = useRef(0)

  rowsRef.current = rows
  baselineRef.current = baseline
  savingRef.current = savingKey !== null
  optionsRef.current = options

  const savedShows = useMemo(() => showRowValues(savedRows ?? []), [savedRows])

  // Relative times ("in 20m") and chips ("Dropping now") move with the clock.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60 * 1000)
    return () => window.clearInterval(timer)
  }, [])

  const displayRows = useMemo<DisplayRow[]>(
    () =>
      orderRowsBySavedNextDrop(rows, savedRows ?? [], showStates).map(
        ({ row, index }) => {
          const liveState = row.values.id
            ? showStates[row.values.id]
            : undefined
          return {
            row,
            index,
            liveState,
            view: buildShowViewModel(
              row.values,
              liveState,
              malDown,
              new Date(now)
            ),
          }
        }
      ),
    [rows, savedRows, showStates, malDown, now]
  )

  function setLoadedShows(shows: ShowFormValues[]) {
    const loadedRows = toShowRows(shows)
    setRows(loadedRows)
    setSavedRows(loadedRows)
  }

  function hasUnsavedLocalEdits(): boolean {
    return (
      baselineRef.current !== '' &&
      serializeShows(showRowValues(rowsRef.current)) !== baselineRef.current
    )
  }

  function applyWatched(result: WatchedResult) {
    if (!result) {
      return
    }

    const { watchedByShowId } = result
    setMalDown(result.malDown)
    setWatchedFresh(true)

    setShowStates((current) => {
      const next = { ...current }
      for (const [showId, watched] of Object.entries(watchedByShowId)) {
        if (!next[showId]) {
          continue
        }
        next[showId] = { ...next[showId], watchedEpisode: watched }
      }
      return next
    })

    const cached = readJsonCache<BootstrapCache>(cacheKeys.bootstrap)
    if (cached?.showStates) {
      for (const [showId, watched] of Object.entries(watchedByShowId)) {
        if (cached.showStates[showId]) {
          cached.showStates[showId].watchedEpisode = watched
        }
      }
      writeJsonCache(cacheKeys.bootstrap, cached)
    }
  }

  async function applyMalBackground() {
    try {
      const syncData = await apiFetch<{
        shows?: Show[]
        changed?: boolean
        showsVersion?: string | null
        watchedByShowId?: Record<string, number | null>
        malDown?: boolean
        resolvedIds?: string[]
        updatedTitles?: string[]
        updatedEpisodeCounts?: string[]
        updatedStartTimes?: string[]
      }>('/api/shows/sync-mal', {
        method: 'POST',
        errorMessage: 'MAL sync failed',
      })

      if (syncData.watchedByShowId) {
        applyWatched({
          watchedByShowId: syncData.watchedByShowId,
          malDown: Boolean(syncData.malDown),
        })
      } else {
        void fetchWatched().then(applyWatched)
      }

      if (syncData.changed && syncData.shows) {
        if (!savingRef.current && !hasUnsavedLocalEdits()) {
          setLoadedShows(syncData.shows.map(showToForm))
        }

        const parts: string[] = []
        if (syncData.resolvedIds?.length) {
          parts.push('linked MAL IDs')
        }
        if (syncData.updatedTitles?.length) {
          parts.push('synced titles from MAL')
        }
        if (syncData.updatedEpisodeCounts?.length) {
          parts.push('synced episode counts from MAL')
        }
        if (syncData.updatedStartTimes?.length) {
          parts.push('synced release times from MAL')
        }
        if (parts.length > 0) {
          toast.success(`Auto-${parts.join(' and ')}.`)
        }
      }
    } catch (error) {
      void fetchWatched().then(applyWatched)
      if (error instanceof ApiError && error.data !== null) {
        console.warn('MAL sync skipped:', error.message)
      } else {
        console.warn(
          'MAL background sync failed:',
          error instanceof Error ? error.message : error
        )
      }
    }
  }

  async function loadRemoteData(
    loadOptions: { silent?: boolean; syncMal?: boolean } = {}
  ) {
    const silent = loadOptions.silent ?? false
    const syncMal = loadOptions.syncMal ?? false

    if (loadInFlightRef.current) {
      return
    }

    if (silent) {
      if (
        savingRef.current ||
        hasUnsavedLocalEdits() ||
        optionsRef.current.isEpisodeSavePending()
      ) {
        return
      }
    }

    loadInFlightRef.current = true
    if (!silent) {
      setLoading(true)
    }

    try {
      const previousSerialized = silent
        ? serializeShows(showRowValues(rowsRef.current))
        : null

      // Start the slow MAL watched lookup alongside bootstrap, not after it.
      // A MAL sync returns watched counts from its own per-show requests, so
      // loads that sync skip this lookup.
      const watchedPromise = syncMal ? null : fetchWatched()
      const bootstrapData = await apiFetch<{
        shows?: Show[]
        showsVersion?: string | null
        showStates?: ShowStates
        airingPlanToWatch?: PlanToWatchSnapshotEntry[]
        returningShows?: ReturningShow[]
      }>('/api/bootstrap', { errorMessage: 'Failed to load shows' })

      const loadedShows = (bootstrapData.shows ?? []).map(showToForm)
      setAiringPlanToWatch(bootstrapData.airingPlanToWatch ?? [])
      setReturningShows(bootstrapData.returningShows ?? [])

      if (silent && (savingRef.current || hasUnsavedLocalEdits())) {
        setShowStates((current) =>
          withKnownWatched(bootstrapData.showStates ?? {}, current)
        )
        lastFetchAtRef.current = Date.now()
        void watchedPromise?.then(applyWatched)
        return
      }

      const nextSerialized = serializeShows(loadedShows)
      setLoadedShows(loadedShows)
      setShowStates((current) =>
        withKnownWatched(bootstrapData.showStates ?? {}, current)
      )
      lastFetchAtRef.current = Date.now()

      const cachedStates =
        readJsonCache<{ showStates: ShowStates }>(cacheKeys.bootstrap)
          ?.showStates ?? {}
      writeJsonCache<BootstrapCache>(cacheKeys.bootstrap, {
        shows: bootstrapData.shows ?? [],
        airingPlanToWatch: bootstrapData.airingPlanToWatch ?? [],
        returningShows: bootstrapData.returningShows ?? [],
        showStates: withKnownWatched(
          bootstrapData.showStates ?? {},
          cachedStates
        ),
      })

      if (
        silent &&
        previousSerialized !== null &&
        previousSerialized !== nextSerialized
      ) {
        toast.success('Shows updated.')
      }

      void watchedPromise?.then(applyWatched)
      if (syncMal) {
        void applyMalBackground()
      }
    } catch (error) {
      if (silent) {
        console.warn(
          'Background refresh failed:',
          error instanceof Error ? error.message : error
        )
        return
      }

      toast.error(apiErrorMessage(error, 'Failed to load shows'))
    } finally {
      loadInFlightRef.current = false
      if (!silent) {
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    const cached = readJsonCache<BootstrapCache>(cacheKeys.bootstrap)

    if (cached?.shows?.length) {
      setLoadedShows(cached.shows.map(showToForm))
      setShowStates(cached.showStates ?? {})
      setAiringPlanToWatch(cached.airingPlanToWatch ?? [])
      setReturningShows(cached.returningShows ?? [])
      setLoading(false)
    }

    void loadRemoteData({ syncMal: true })
    // Initial load only; background refresh is handled separately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const interval = window.setInterval(() => {
      void loadRemoteData({ silent: true })
    }, AUTO_REFRESH_MS)

    function onVisibilityChange() {
      if (document.visibilityState !== 'visible') {
        return
      }

      if (Date.now() - lastFetchAtRef.current < FOCUS_REFRESH_MIN_INTERVAL_MS) {
        return
      }

      void loadRemoteData({ silent: true })
    }

    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function updateRow(
    key: string,
    update: (values: ShowFormValues) => ShowFormValues
  ) {
    setRows((current) =>
      current.map((row) =>
        row.key === key ? { ...row, values: update(row.values) } : row
      )
    )
  }

  function updateShow<K extends keyof ShowFormValues>(
    key: string,
    field: K,
    value: ShowFormValues[K]
  ) {
    updateRow(key, (values) => ({ ...values, [field]: value }))
  }

  function updateSchedule(
    key: string,
    field: keyof ShowFormValues['schedule'],
    value: string
  ) {
    updateRow(key, (values) => ({
      ...values,
      schedule: { ...values.schedule, [field]: value },
    }))
  }

  /** Adds an empty row and returns its key, so its sheet can open. */
  function addShow(): string {
    const row = newShowRow()
    setRows((current) => [...current, row])
    return row.key
  }

  // Drops a show the server already took out of Watching from the screen.
  // Moves (lib/list-moves.ts) update the stored lists themselves.
  function removeShowRow(showId: string): void {
    setRows((current) => current.filter((row) => row.values.id !== showId))
    setSavedRows((current) =>
      current ? current.filter((row) => row.values.id !== showId) : current
    )
    setShowStates((current) => {
      const next = { ...current }
      delete next[showId]
      return next
    })
  }

  /** The row as last loaded or saved; undefined for a show not yet saved. */
  function savedRowFor(key: string): ShowRow | undefined {
    return savedRows?.find((row) => row.key === key)
  }

  /** Whether the row's Setup differs from what's saved (or, for a new show, from empty). */
  function isRowDirty(key: string): boolean {
    const row = rows.find((entry) => entry.key === key)
    if (!row) {
      return false
    }
    const baselineValues = savedRowFor(key)?.values ?? emptyShowForm()
    return serializeShows([row.values]) !== serializeShows([baselineValues])
  }

  /** Puts the server's copy of a saved show into its row and the cache. */
  function applySavedShow(key: string, show: Show, isNew: boolean): string {
    const values = showToForm(show)
    const savedRow = { key: isNew ? showRowKey(values.id) : key, values }
    setRows((current) =>
      current.map((row) => (row.key === key ? savedRow : row))
    )
    setSavedRows((current) =>
      isNew
        ? [...(current ?? []), savedRow]
        : (current ?? []).map((row) => (row.key === key ? savedRow : row))
    )
    updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) =>
      isNew
        ? { ...cached, shows: [...(cached.shows ?? []), show] }
        : replaceBootstrapShow(cached, show)
    )
    searchIndex.invalidate()
    return savedRow.key
  }

  /**
   * Saves one show's Setup: one Save, one commit. Returns the row's key after
   * saving (a new show's key changes once it has an ID), or null on failure.
   */
  async function saveShow(key: string): Promise<string | null> {
    const row = rowsRef.current.find((entry) => entry.key === key)
    if (!row) {
      return null
    }
    const loaded = savedRowFor(key)?.values ?? null

    setSavingKey(key)
    try {
      // A 409 (this show changed elsewhere) throws here, keeping the edits.
      const data = await apiFetch<{ show?: Show }>('/api/shows/show', {
        method: 'PUT',
        json: { show: row.values, loaded },
        errorMessage: 'Failed to save show',
      })
      if (!data.show) {
        return null
      }
      const savedKey = applySavedShow(key, data.show, !loaded)
      toast.success(
        loaded
          ? 'Saved to GitHub. The checker uses it on its next run.'
          : `Added "${data.show.title}". The checker picks it up on its next run.`
      )
      return savedKey
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to save show'))
      return null
    } finally {
      setSavingKey(null)
    }
  }

  /** Drops unsaved Setup edits; a show that was never saved goes away. */
  function revertShow(key: string) {
    const saved = savedRowFor(key)
    setRows((current) =>
      saved
        ? current.map((row) => (row.key === key ? saved : row))
        : current.filter((row) => row.key !== key)
    )
  }

  /** Removes a show from shows.json, after a confirm; true once it's gone. */
  async function removeShow(key: string): Promise<boolean> {
    const loaded = savedRowFor(key)?.values
    if (!loaded) {
      setRows((current) => current.filter((row) => row.key !== key))
      return true
    }
    const label = loaded.title || loaded.id
    if (
      !(await confirm({
        title: `Remove "${label}"?`,
        description:
          'The checker stops checking it, and its Calendar events and Discord entry are cleaned up.',
        confirmLabel: 'Remove',
        destructive: true,
      }))
    ) {
      return false
    }

    try {
      const data = await apiFetch<{ cleanupTriggered?: boolean }>(
        '/api/shows/show',
        {
          method: 'DELETE',
          json: { loaded },
          errorMessage: 'Failed to remove show',
        }
      )
      removeShowRow(loaded.id)
      // Keep it out of the cached list too, or the next visit shows it again
      // until the fetch lands.
      updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) =>
        withoutBootstrapShow(cached, loaded.id)
      )
      searchIndex.invalidate()
      toast.success(
        data.cleanupTriggered
          ? `Removed "${label}". Calendar and Discord cleanup will run shortly.`
          : `Removed "${label}". The next run cleans up Calendar and Discord.`
      )
      return true
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to remove show'))
      return false
    }
  }

  /** Removes one break straight away; other unsaved Setup edits stay unsaved. */
  async function removeBreak(key: string, index: number) {
    const saved = savedRowFor(key)?.values
    const entry = saved?.schedule.breaks?.[index]
    if (!saved || !entry) {
      return
    }
    if (
      !(await confirm({
        title: `Remove the ${describeBreak(entry)} of "${saved.title || saved.id}"?`,
        description: 'Later drops move back.',
        confirmLabel: 'Remove break',
        destructive: true,
      }))
    ) {
      return
    }

    const { breaks: current = [], ...rest } = saved.schedule
    const breaks = current.filter((_, entryIndex) => entryIndex !== index)
    const next = {
      ...saved,
      schedule: breaks.length > 0 ? { ...rest, breaks } : rest,
    }

    try {
      const data = await apiFetch<{ show?: Show }>('/api/shows/show', {
        method: 'PUT',
        json: { show: next, loaded: saved },
        errorMessage: 'Failed to remove break',
      })
      if (!data.show) {
        return
      }
      const values = showToForm(data.show)
      setSavedRows((current) =>
        (current ?? []).map((row) => (row.key === key ? { key, values } : row))
      )
      // Keep any other unsaved Setup edits on the row.
      updateRow(key, (row) => {
        const { breaks: _removed, ...schedule } = row.schedule
        return {
          ...row,
          schedule: values.schedule.breaks
            ? { ...schedule, breaks: values.schedule.breaks }
            : schedule,
        }
      })
      const updatedShow = data.show
      updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) =>
        replaceBootstrapShow(cached, updatedShow)
      )
      toast.success('Break removed. Later drops move back.')
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to remove break'))
    }
  }

  async function addBreak(show: ShowFormValues, weeks = 1) {
    if (!show.id) {
      return
    }

    const label = show.title || show.id
    const summary = showStates[show.id]
    const afterEpisode = getBreakAfterEpisode(
      formScheduleToSchedule(show),
      summary?.lastEpisodeNumber
    )
    // A break AniList already shows needs no manual one; adding one anyway
    // means an extra break on top of it.
    const aniListGap = getAniListGapWeeks(summary?.airingSchedule, afterEpisode)
    const nextBroadcast =
      summary?.airingSchedule?.episodes[String(afterEpisode + 1)]
    const question = aniListGap
      ? {
          title: `Add another ${weeks}-week break to "${label}"?`,
          description: `AniList already shows a ${aniListGap}-week gap after episode ${afterEpisode}${
            nextBroadcast
              ? ` (episode ${afterEpisode + 1} broadcasts ${formatEasternDateTime(nextBroadcast)})`
              : ''
          }, and drops already follow it. This adds another break on top of it.`,
        }
      : {
          title: `Add a ${weeks}-week break to "${label}"?`,
          description: `After episode ${afterEpisode}. Later drops shift and Discord/Calendar events rebuild.`,
        }
    if (!(await confirm({ ...question, confirmLabel: 'Add break' }))) {
      return
    }

    try {
      const data = await apiFetch<{
        workflowTriggered?: boolean
        show?: Show
        showsVersion?: string | null
        showsVersionBefore?: string | null
      }>('/api/shows/break', {
        method: 'POST',
        json: { showId: show.id, weeks, onTopOfAniList: aniListGap > 0 },
        errorMessage: 'Failed to add break',
      })

      // Apply the server's copy of just this show: no refetch, and unsaved
      // edits on other shows stay on screen.
      if (data.show) {
        const updated = showToForm(data.show)
        setRows((current) => replaceShowInRows(current, updated))
        setSavedRows((current) =>
          current ? replaceShowInRows(current, updated) : current
        )
        const updatedShow = data.show
        updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) =>
          replaceBootstrapShow(cached, updatedShow)
        )
      }

      toast.success(
        data.workflowTriggered
          ? 'Break added. Forced check started to rebuild events.'
          : 'Break added. Run Actions → Check with force to rebuild events.'
      )
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to add break'))
    }
  }

  /** Updates the show's state summary on screen and in the cache. */
  function setLocalAnnouncedBreak(
    showId: string,
    update: (summary: ShowStateSummary) => ShowStateSummary
  ) {
    setShowStates((current) =>
      current[showId]
        ? { ...current, [showId]: update(current[showId]) }
        : current
    )
    updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) =>
      cached.showStates?.[showId]
        ? {
            ...cached,
            showStates: {
              ...cached.showStates,
              [showId]: update(cached.showStates[showId]),
            },
          }
        : cached
    )
  }

  async function confirmAnnouncedBreak(show: ShowFormValues) {
    const summary = showStates[show.id]
    const suggestion = getAnnouncedBreakSuggestion(
      formScheduleToSchedule(show),
      summary?.announcedBreak,
      summary?.airingSchedule
    )
    if (!show.id || !suggestion) {
      return
    }
    const label = show.title || show.id
    if (
      !(await confirm({
        title: `Add a ${describeBreak(suggestion)} of "${label}"?`,
        description: 'Later drops shift and Discord/Calendar events rebuild.',
        confirmLabel: 'Add break',
      }))
    ) {
      return
    }

    try {
      const data = await apiFetch<{
        workflowTriggered?: boolean
        show?: Show
        showsVersion?: string | null
        showsVersionBefore?: string | null
      }>('/api/shows/announced-break', {
        method: 'POST',
        json: { showId: show.id, action: 'confirm' },
        errorMessage: 'Failed to add break',
      })

      if (data.show) {
        const updated = showToForm(data.show)
        setRows((current) => replaceShowInRows(current, updated))
        setSavedRows((current) =>
          current ? replaceShowInRows(current, updated) : current
        )
        const updatedShow = data.show
        updateJsonCache<BootstrapCache>(cacheKeys.bootstrap, (cached) =>
          replaceBootstrapShow(cached, updatedShow)
        )
      }
      setLocalAnnouncedBreak(show.id, (current) => ({
        ...current,
        announcedBreak: null,
      }))

      toast.success(
        data.workflowTriggered
          ? 'Break added. Forced check started to rebuild events.'
          : 'Break added. Run Actions → Check with force to rebuild events.'
      )
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to add break'))
    }
  }

  async function dismissAnnouncedBreak(show: ShowFormValues) {
    if (!show.id) {
      return
    }
    try {
      await apiFetch('/api/shows/announced-break', {
        method: 'POST',
        json: { showId: show.id, action: 'dismiss' },
        errorMessage: 'Failed to dismiss announced break',
      })
      setLocalAnnouncedBreak(show.id, (current) => ({
        ...current,
        announcedBreak: current.announcedBreak
          ? { ...current.announcedBreak, status: 'dismissed' }
          : null,
      }))
      toast.success('Announced break dismissed.')
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to dismiss announced break'))
    }
  }

  // Every fresh count (app open, focus refresh, an episode marked watched)
  // updates the Home Screen icon. MAL down leaves it alone.
  useEffect(() => {
    if (!watchedFresh || malDown) {
      return
    }
    void syncAppBadge(
      displayRows.filter(({ view }) => view.badge.behind).length
    )
  }, [watchedFresh, malDown, displayRows])

  return {
    rows,
    displayRows,
    showStates,
    savedShows,
    airingPlanToWatch,
    setAiringPlanToWatch,
    returningShows,
    reload: () => loadRemoteData({ silent: true }),
    setShowStates,
    malDown,
    setMalDown,
    loading,
    savingKey,
    isRowDirty,
    addShow,
    updateShow,
    updateSchedule,
    saveShow,
    revertShow,
    removeShow,
    removeShowRow,
    addBreak,
    removeBreak,
    confirmAnnouncedBreak,
    dismissAnnouncedBreak,
  }
}
