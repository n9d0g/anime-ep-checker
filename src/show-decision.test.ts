import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import {
  decideShow,
  decideSnapshot,
  planShowLookup,
  type PlannedDrop,
} from './show-decision.ts'
import type { EpisodeSnapshot } from './types.ts'
import type { Show, ShowState } from '../shared/types.ts'

const SHOW: Show = {
  id: 'frieren',
  title: 'Frieren',
  provider: 'crunchyroll',
  seriesId: 'series-frieren',
  schedule: {
    mode: 'ongoing',
    startAt: '2026-09-01T15:00:00.000Z',
    startEpisode: 1,
    episodeCount: null,
    premiereBatchSize: 1,
  },
}

/** Episode 3 drops 2026-09-15T15:00Z. */
const EP3: PlannedDrop = {
  episode: 3,
  expectedAt: new Date('2026-09-15T15:00:00.000Z'),
}
const NOW = new Date('2026-09-15T16:00:00.000Z')

function state(episode: number, extra: Partial<ShowState> = {}): ShowState {
  return {
    lastEpisodeId: `ep-${episode}`,
    lastEpisodeNumber: String(episode),
    lastEpisodeTitle: '',
    lastNotifiedAt: '2026-09-08T15:00:00.000Z',
    seasonId: 'season-1',
    seasonTitle: 'Season 1',
    episodeOffset: 0,
    ...extra,
  }
}

function snapshot(
  episode: number,
  extra: Partial<EpisodeSnapshot> = {}
): EpisodeSnapshot {
  return {
    provider: 'crunchyroll',
    seriesId: 'series-frieren',
    seriesTitle: 'Frieren',
    seasonId: 'season-1',
    seasonTitle: 'Season 1',
    episode: { id: `ep-${episode}`, episode: String(episode) },
    watchUrl: '',
    ...extra,
  }
}

function lastSeason(episode: number): EpisodeSnapshot {
  return snapshot(episode, {
    episode: {
      id: `ep-${episode}`,
      episode: String(episode),
      availableAt: '2026-06-01T15:00:00.000Z',
    },
  })
}

test('plan: no next drop once the schedule has ended', () => {
  const show = {
    ...SHOW,
    schedule: { ...SHOW.schedule, mode: 'finite' as const, episodeCount: 2 },
  }
  assert.deepEqual(
    planShowLookup({ show, previousState: state(2), now: NOW, force: true }),
    { kind: 'schedule_ended' }
  )
})

test('plan: no expected time when the start time is invalid', () => {
  const show = { ...SHOW, schedule: { ...SHOW.schedule, startAt: 'soon' } }
  assert.deepEqual(
    planShowLookup({ show, previousState: state(2), now: NOW, force: false }),
    { kind: 'no_expected_time', episode: 3 }
  )
})

test('plan: outside the drop window unless forced', () => {
  const now = new Date('2026-09-14T15:00:00.000Z')
  const input = { show: SHOW, previousState: state(2), now }
  assert.deepEqual(planShowLookup({ ...input, force: false }), {
    kind: 'outside_drop_window',
    nextDrop: EP3,
  })
  assert.deepEqual(planShowLookup({ ...input, force: true }), {
    kind: 'look_up',
    nextDrop: EP3,
    mode: null,
  })
})

test('plan: drop window, then late slots', () => {
  const plan = (iso: string) =>
    planShowLookup({
      show: SHOW,
      previousState: state(2),
      now: new Date(iso),
      force: false,
    })
  assert.deepEqual(plan('2026-09-15T14:55:00.000Z'), {
    kind: 'look_up',
    nextDrop: EP3,
    mode: 'drop_window',
  })
  assert.deepEqual(plan('2026-09-15T17:00:00.000Z'), {
    kind: 'look_up',
    nextDrop: EP3,
    mode: 'late_slot',
  })
  assert.equal(plan('2026-09-15T17:10:00.000Z').kind, 'outside_drop_window')
})

test('first sight of last season only is a previous-season baseline', () => {
  const decision = decideSnapshot({
    show: SHOW,
    previousState: null,
    snapshot: lastSeason(12),
    nextDrop: { episode: 1, expectedAt: new Date(SHOW.schedule.startAt) },
    now: NOW,
  })
  assert.deepEqual(decision, {
    kind: 'previous_season_baseline',
    state: {
      lastEpisodeId: 'previous-season',
      lastEpisodeNumber: '0',
      lastEpisodeTitle: '',
      lastNotifiedAt: NOW.toISOString(),
      seasonId: '',
      seasonTitle: '',
      waitingNotifiedForEpisode: null,
    },
  })
})

test('a tracked show still on last season gets no alert', () => {
  const decision = decideSnapshot({
    show: SHOW,
    previousState: state(0, { episodeOffset: undefined }),
    snapshot: lastSeason(12),
    nextDrop: { episode: 1, expectedAt: new Date(SHOW.schedule.startAt) },
    now: NOW,
  })
  assert.deepEqual(decision, { kind: 'previous_season_on_provider' })
})

test('first sight below the next drop is a baseline', () => {
  // checkShows can't reach this today: with no saved state the next drop is
  // the start episode, and a current-season snapshot is renumbered to at least
  // that. Recorded so the branch keeps its behaviour.
  const decision = decideSnapshot({
    show: SHOW,
    previousState: null,
    snapshot: snapshot(1, {
      seasonEpisodes: [{ episode: 1, availableAt: null, available: true }],
    }),
    nextDrop: EP3,
    now: NOW,
  })
  assert.equal(decision.kind, 'baseline')
  assert.equal(decision.kind === 'baseline' && decision.state.episodeOffset, 0)
  assert.equal(
    decision.kind === 'baseline' && decision.state.lastEpisodeNumber,
    '1'
  )
})

test('first sight at or past the next drop is a catch-up alert', () => {
  const decision = decideSnapshot({
    show: SHOW,
    previousState: null,
    snapshot: snapshot(3, {
      seasonEpisodes: [1, 2, 3].map((episode) => ({
        episode,
        availableAt: null,
        available: true,
      })),
    }),
    nextDrop: { episode: 1, expectedAt: new Date(SHOW.schedule.startAt) },
    now: NOW,
  })
  assert.equal(decision.kind, 'episode_alert')
  if (decision.kind !== 'episode_alert') return
  assert.equal(decision.catchUp, true)
  assert.equal(decision.episodeNumber, 3)
  assert.equal(decision.expectedDropAt, EP3.expectedAt.toISOString())
  assert.equal(decision.state.lastEpisodeNumber, '3')
  assert.equal(decision.state.episodeOffset, 0)
})

test('a new episode alerts the next drop and keeps the rest of the state', () => {
  const decision = decideSnapshot({
    show: SHOW,
    previousState: state(2, {
      malMeanScore: 9.1,
      waitingNotifiedForEpisode: 3,
    }),
    snapshot: snapshot(4),
    nextDrop: EP3,
    now: NOW,
  })
  assert.deepEqual(decision, {
    kind: 'episode_alert',
    catchUp: false,
    episodeNumber: 3,
    expectedDropAt: EP3.expectedAt.toISOString(),
    snapshot: {
      ...snapshot(4),
      episode: { id: 'ep-4', episode: 4 },
      seasonEpisodes: undefined,
    },
    snapshotEpisode: 4,
    state: {
      ...state(2, { malMeanScore: 9.1 }),
      lastEpisodeId: 'ep-4',
      lastEpisodeNumber: '3',
      lastNotifiedAt: NOW.toISOString(),
      waitingNotifiedForEpisode: null,
    },
  })
})

test('past the grace period the next drop gets one still-waiting alert', () => {
  const input = { show: SHOW, snapshot: snapshot(2), nextDrop: EP3, now: NOW }
  assert.deepEqual(decideSnapshot({ ...input, previousState: state(2) }), {
    kind: 'still_waiting',
    episodeNumber: 3,
    expectedDropAt: EP3.expectedAt.toISOString(),
    airedAt: null,
    announcedBreak: null,
    snapshotEpisode: 2,
    state: { ...state(2), waitingNotifiedForEpisode: 3 },
  })
  assert.deepEqual(
    decideSnapshot({
      ...input,
      previousState: state(2, { waitingNotifiedForEpisode: 3 }),
    }),
    { kind: 'not_out_yet', episodeNumber: 3, snapshotEpisode: 2 }
  )
})

test('still waiting carries the broadcast time once AniList says it aired', () => {
  const input = {
    show: SHOW,
    snapshot: snapshot(2),
    nextDrop: EP3,
    previousState: state(2),
  }
  const airingSchedule = {
    fetchedAt: '2026-09-15T00:00:00.000Z',
    episodes: { '3': '2026-09-15T14:30:00.000Z' },
  }
  const aired = decideSnapshot({ ...input, now: NOW, airingSchedule })
  assert.equal(
    aired.kind === 'still_waiting' && aired.airedAt,
    '2026-09-15T14:30:00.000Z'
  )

  const notYetAired = decideSnapshot({
    ...input,
    now: NOW,
    airingSchedule: {
      ...airingSchedule,
      episodes: { '3': '2026-09-15T17:00:00.000Z' },
    },
  })
  assert.equal(
    notYetAired.kind === 'still_waiting' && notYetAired.airedAt,
    null
  )
})

test("still waiting carries the next episode's pending announced break only", () => {
  const announced = {
    episode: 3,
    newDate: '2026-09-22',
    sourceUrl: null,
    status: 'pending' as const,
    announcedAt: '2026-09-14T15:00:00.000Z',
  }
  const decide = (announcedBreak: typeof announced) => {
    const decision = decideSnapshot({
      show: SHOW,
      snapshot: snapshot(2),
      nextDrop: EP3,
      now: NOW,
      previousState: state(2, { announcedBreak }),
    })
    return decision.kind === 'still_waiting' ? decision.announcedBreak : 'n/a'
  }
  assert.deepEqual(decide(announced), announced)
  assert.equal(decide({ ...announced, status: 'dismissed' as never }), null)
  assert.equal(decide({ ...announced, episode: 4 }), null)
})

test('within the grace period the next drop is just not out yet', () => {
  assert.deepEqual(
    decideSnapshot({
      show: SHOW,
      previousState: state(2),
      snapshot: snapshot(2),
      nextDrop: EP3,
      now: new Date('2026-09-15T15:15:00.000Z'),
    }),
    { kind: 'not_out_yet', episodeNumber: 3, snapshotEpisode: 2 }
  )
})

test('an AniList fallback snapshot is already in season numbering and alerts as-is', () => {
  // Bleach: no saved offset, last recorded episode 2, AniList says episode 3
  // aired. Offset resolution would read episode 3 as this season's first and
  // renumber it to 1, so the show would wait forever.
  const decision = decideSnapshot({
    show: { ...SHOW, provider: 'disney' },
    previousState: state(2, { episodeOffset: null }),
    snapshot: snapshot(3, {
      provider: 'disney',
      episode: { id: 'anilist-60636-3', episode: 3, availableAt: null },
      seasonNumbered: true,
    }),
    nextDrop: EP3,
    now: NOW,
  })

  assert.equal(decision.kind, 'episode_alert')
  if (decision.kind !== 'episode_alert') return
  assert.equal(decision.episodeNumber, 3)
  // No offset is learned from AniList's numbering.
  assert.equal(decision.state.episodeOffset, null)
})

test("an announced break doesn't move the drop window", () => {
  const announcedBreak = {
    episode: 3,
    newDate: '2026-09-22',
    sourceUrl: null,
    status: 'pending' as const,
    announcedAt: '2026-09-14T15:00:00.000Z',
  }
  const plan = (previousState: ShowState) =>
    planShowLookup({ show: SHOW, previousState, now: NOW, force: false })
  assert.deepEqual(plan(state(2, { announcedBreak })), plan(state(2)))
})

// ---------------------------------------------------------------------------
// decideShow: the show's complete next state, reasons and alert.
// ---------------------------------------------------------------------------

const NO_ANILIST = { airingSchedule: null, episodesChanged: false }
const LOOK_UP_EP3 = { kind: 'look_up', nextDrop: EP3, mode: null } as const
const SKIPPED = { kind: 'outside_drop_window', nextDrop: EP3 } as const

function airing(fetchedAt: string, ep3 = '2026-09-15T14:00:00.000Z') {
  return { fetchedAt, episodes: { '3': ep3 } }
}

test('a skipped lookup still takes the refreshed AniList schedule', () => {
  const refreshed = airing(NOW.toISOString())

  const outcome = decideShow({
    show: SHOW,
    previousState: state(2),
    aniList: { airingSchedule: refreshed, episodesChanged: true },
    plan: SKIPPED,
    snapshot: null,
    now: NOW,
  })

  assert.deepEqual(outcome, {
    state: { ...state(2), airingSchedule: refreshed },
    reasons: ['AniList airing schedule Frieren'],
    alert: null,
    decision: null,
  })
})

test('AniList is worth a commit when its times change or once a day', () => {
  const decide = (
    saved: ReturnType<typeof airing>,
    refreshed: ReturnType<typeof airing>,
    episodesChanged: boolean
  ) =>
    decideShow({
      show: SHOW,
      previousState: state(2, { airingSchedule: saved }),
      aniList: { airingSchedule: refreshed, episodesChanged },
      plan: SKIPPED,
      snapshot: null,
      now: NOW,
    })

  const hourOld = airing('2026-09-15T15:00:00.000Z')
  const dayOld = airing('2026-09-14T15:00:00.000Z')
  const fresh = airing(NOW.toISOString())
  assert.deepEqual(decide(hourOld, fresh, false).reasons, [])
  assert.deepEqual(decide(hourOld, fresh, false).state?.airingSchedule, fresh)
  assert.deepEqual(decide(dayOld, fresh, false).reasons, [
    'AniList airing schedule checked Frieren',
  ])
  assert.deepEqual(decide(hourOld, fresh, true).reasons, [
    'AniList airing schedule Frieren',
  ])
})

test('the official site is saved when AniList lists a different one', () => {
  const decide = (officialSiteUrl: string | null | undefined) =>
    decideShow({
      show: SHOW,
      previousState: state(2, { officialSiteUrl: 'https://frieren-anime.jp/' }),
      aniList: { ...NO_ANILIST, officialSiteUrl },
      plan: SKIPPED,
      snapshot: null,
      now: NOW,
    })

  assert.deepEqual(decide('https://frieren-anime.jp/').reasons, [])
  assert.deepEqual(decide(undefined).reasons, [])
  const changed = decide(null)
  assert.deepEqual(changed.reasons, ['AniList official site Frieren'])
  assert.equal(changed.state?.officialSiteUrl, null)
})

test('a first state starts with the AniList schedule and official site', () => {
  const refreshed = airing(NOW.toISOString())

  const outcome = decideShow({
    show: SHOW,
    previousState: null,
    aniList: {
      airingSchedule: refreshed,
      episodesChanged: true,
      officialSiteUrl: 'https://frieren-anime.jp/',
    },
    plan: { kind: 'look_up', nextDrop: { ...EP3, episode: 1 }, mode: null },
    snapshot: snapshot(3, {
      seasonEpisodes: [1, 2, 3].map((episode) => ({
        episode,
        availableAt: null,
        available: true,
      })),
    }),
    now: NOW,
  })

  assert.equal(outcome.state?.lastEpisodeNumber, '3')
  assert.deepEqual(outcome.state?.airingSchedule, refreshed)
  assert.equal(outcome.state?.officialSiteUrl, 'https://frieren-anime.jp/')
  // Untracked, so nothing to save the AniList data on until this state.
  assert.deepEqual(outcome.reasons, [
    'catch-up episode alert Frieren ep 3',
    'latest snapshot frieren ep 3',
  ])
})

test('the latest snapshot episode is remembered once', () => {
  const decide = (previousState: ShowState) =>
    decideShow({
      show: SHOW,
      previousState,
      aniList: NO_ANILIST,
      plan: LOOK_UP_EP3,
      snapshot: snapshot(2),
      now: new Date('2026-09-15T15:05:00.000Z'),
    })

  const first = decide(state(2))
  assert.equal(first.state?.lastSnapshotEpisode, 2)
  assert.deepEqual(first.reasons, ['latest snapshot frieren ep 2'])
  assert.deepEqual(decide(first.state!).reasons, [])
})

test('a drop asks for its alert with the timing status', () => {
  const outcome = decideShow({
    show: SHOW,
    previousState: state(2),
    aniList: NO_ANILIST,
    plan: LOOK_UP_EP3,
    snapshot: snapshot(3, {
      episode: {
        id: 'ep-3',
        episode: '3',
        availableAt: '2026-09-15T15:30:00.000Z',
      },
    }),
    now: NOW,
  })

  assert.equal(outcome.alert?.kind, 'drop')
  assert.equal(
    outcome.alert?.kind === 'drop' && outcome.alert.timingStatus,
    'late'
  )
  assert.deepEqual(outcome.reasons, [
    'episode alert Frieren ep 3',
    'latest snapshot frieren ep 3',
  ])
})

test('first sight without season episodes counts from the start episode', () => {
  const outcome = decideShow({
    show: SHOW,
    previousState: null,
    aniList: NO_ANILIST,
    plan: { kind: 'look_up', nextDrop: { ...EP3, episode: 1 }, mode: null },
    snapshot: snapshot(3),
    now: NOW,
  })

  // The provider's episode 3 becomes the season's episode 1 (offset 2).
  assert.equal(outcome.alert?.episodeNumber, 1)
  assert.equal(outcome.state?.lastEpisodeNumber, '1')
  assert.equal(outcome.state?.episodeOffset, 2)
})

test('a tracked show still on last season changes nothing', () => {
  const previous = state(0, {
    episodeOffset: undefined,
    lastSnapshotEpisode: 0,
  })

  const outcome = decideShow({
    show: SHOW,
    previousState: previous,
    aniList: NO_ANILIST,
    plan: {
      kind: 'look_up',
      nextDrop: { episode: 1, expectedAt: new Date(SHOW.schedule.startAt) },
      mode: null,
    },
    snapshot: lastSeason(12),
    now: NOW,
  })

  assert.deepEqual(outcome.state, previous)
  assert.deepEqual(outcome.reasons, [])
  assert.equal(outcome.alert, null)
})

test('the plan follows the AniList schedule, so a break moves the drop window', () => {
  // AniList breaks a week after episode 2: episode 3 airs a week later.
  const plan = planShowLookup({
    show: SHOW,
    previousState: state(2),
    now: EP3.expectedAt,
    force: false,
    airingSchedule: {
      fetchedAt: '2026-09-15T00:00:00.000Z',
      episodes: {
        '1': '2026-09-01T14:00:00.000Z',
        '2': '2026-09-08T14:00:00.000Z',
        '3': '2026-09-22T14:00:00.000Z',
      },
    },
  })

  assert.equal(plan.kind, 'outside_drop_window')
})

test('after a hold, several missed episodes get one alert, for the latest', () => {
  const decide = (previousState: ShowState, latest: number) =>
    decideShow({
      show: SHOW,
      previousState,
      aniList: { airingSchedule: null, episodesChanged: false },
      plan: { kind: 'look_up', nextDrop: EP3, mode: null },
      snapshot: snapshot(latest),
      now: NOW,
    })
  const alerted = ({ alert, state: next }: ReturnType<typeof decide>) => [
    alert?.kind === 'drop' ? [alert.episodeNumber, alert.catchUp] : null,
    next?.lastEpisodeNumber,
    next?.restored,
  ]

  const restored = state(2, { restored: true, waitingNotifiedForEpisode: 3 })
  assert.deepEqual(alerted(decide(restored, 5)), [[5, true], '5', undefined])
  assert.deepEqual(alerted(decide(restored, 3)), [[3, false], '3', undefined])
  assert.deepEqual(alerted(decide(restored, 2)), [null, '2', undefined])
  // Never held: one alert per episode, in order.
  assert.deepEqual(alerted(decide(state(2), 5)), [[3, false], '3', undefined])
})
