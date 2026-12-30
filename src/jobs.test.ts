import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import { createAlertRecorder } from './alerts.ts'
import { JOBS, runJobs, type Job } from './jobs.ts'
import type { FetchFeed } from './reddit-feeds.ts'
import { decideGate } from './should-run.ts'
import { getDueKarmaRankingWeek } from '../shared/karma-ranking.ts'
import type { Show, StateFile } from '../shared/types.ts'

const show: Show = {
  id: 'show',
  title: 'Show',
  provider: 'crunchyroll',
  schedule: {
    mode: 'finite',
    // Thursday 15:00 UTC; episode 4 drops 2026-10-22T15:00Z.
    startAt: '2026-10-01T15:00:00.000Z',
    startEpisode: 1,
    episodeCount: 12,
    premiereBatchSize: 1,
  },
}

const hoursBefore = (now: string, hours: number) =>
  new Date(Date.parse(now) - hours * 60 * 60 * 1000).toISOString()

/** State where no job is due at `now`, before `meta` and `shows` overrides. */
function quietState(
  now: string,
  meta: StateFile['meta'] = {},
  shows: StateFile['shows'] = {}
): StateFile {
  const week = getDueKarmaRankingWeek(new Date(now))
  return {
    shows,
    meta: {
      planToWatchCheckedAt: hoursBefore(now, 1),
      relatedAnimeCheckedAt: now,
      platformsCheckedAt: hoursBefore(now, 1),
      redditUserFeeds: {
        'animecorner-site': {
          seenPostIds: ['t3_old'],
          checkedAt: '2026-10-16T12:00:00.000Z',
          lastPostPublishedAt: '2026-10-16T12:00:00.000Z',
        },
      },
      ...(week
        ? { karmaRanking: { weekEnding: week.weekEnding, sentAt: now } }
        : {}),
      ...meta,
    },
  }
}

const showState = (state: Partial<StateFile['shows'][string]>) =>
  ({ lastEpisodeNumber: '3', ...state }) as StateFile['shows'][string]

const newPostFeed: FetchFeed = async () => ({
  ok: true,
  posts: [
    {
      id: 't3_new',
      title: 'Fall 2026 Anime Rankings – Week 2',
      href: 'https://www.animecorner.me/rankings-week-2',
      published: null,
      subreddit: null,
    },
  ],
})

/** The real due rules with run steps that do nothing. */
const stubbedJobs: Job[] = JOBS.map((job) => ({
  ...job,
  run: async () => ({ changed: false, reasons: [] }),
}))

async function ranByCheck(
  shows: Show[],
  state: StateFile,
  now: string,
  force = false,
  fetchFeed: FetchFeed = newPostFeed
) {
  const { ran } = await runJobs(
    {
      shows,
      state: structuredClone(state),
      now: new Date(now),
      force,
      fetchFeed,
      alerts: createAlertRecorder(),
      dryRun: true,
      calendar: {},
      platforms: { shows: {} },
    },
    stubbedJobs
  )
  return ran
}

const SCENARIOS: Array<{
  name: string
  now: string
  shows?: Show[]
  state: (now: string) => StateFile
  due: string[]
}> = [
  {
    name: 'nothing due',
    now: '2026-10-22T12:00:00.000Z',
    state: quietState,
    due: [],
  },
  {
    name: 'plan to watch a day old',
    now: '2026-10-22T12:00:00.000Z',
    state: (now) =>
      quietState(now, { planToWatchCheckedAt: hoursBefore(now, 24) }),
    due: ['Plan to watch'],
  },
  {
    name: 'a show awaiting return, never checked',
    now: '2026-10-22T12:00:00.000Z',
    state: (now) =>
      quietState(now, {
        onHold: {
          updatedAt: now,
          entries: [
            {
              show,
              heldAt: now,
              awaitingReturn: { officialNewsUrl: null, markedAt: now },
            },
          ],
        },
      }),
    due: ['Return announcements'],
  },
  {
    name: 'Sunday, related anime not yet checked',
    now: '2026-10-25T16:00:00.000Z',
    state: (now) =>
      quietState(now, { relatedAnimeCheckedAt: '2026-10-18T16:00:00.000Z' }),
    due: ['Related anime'],
  },
  {
    name: 'Sunday 20:00 Eastern, karma ranking unsent',
    now: '2026-11-23T01:00:00.000Z',
    state: (now) => ({
      ...quietState(now),
      meta: { ...quietState(now).meta, karmaRanking: undefined },
    }),
    due: ['Karma ranking'],
  },
  {
    name: 'Friday poll slot with a new ranking post',
    now: '2026-10-23T12:00:00.000Z',
    state: quietState,
    due: ['Ranking posts'],
  },
  {
    name: 'a feed with no baseline',
    now: '2026-10-22T12:00:00.000Z',
    state: (now) => quietState(now, { redditUserFeeds: {} }),
    due: ['Ranking posts'],
  },
  {
    name: 'just after a drop, announcement check not yet read',
    now: '2026-10-15T18:00:00.000Z',
    shows: [show],
    state: (now) =>
      quietState(
        now,
        {},
        {
          show: showState({
            lastNotifiedAt: '2026-10-15T15:05:00.000Z',
            announcementCheckedAt: '2026-10-15T15:00:00.000Z',
          }),
        }
      ),
    due: ['Announced breaks'],
  },
  {
    name: 'platforms a day old',
    now: '2026-10-22T12:00:00.000Z',
    state: (now) =>
      quietState(now, { platformsCheckedAt: hoursBefore(now, 24) }),
    due: ['Platforms'],
  },
  {
    name: 'a removed show still in state',
    now: '2026-10-22T12:00:00.000Z',
    state: (now) => quietState(now, {}, { gone: showState({}) }),
    due: ['Removed show cleanup'],
  },
]

for (const scenario of SCENARIOS) {
  test(`the gate gives a reason for a job exactly when the check runs it: ${scenario.name}`, async () => {
    const shows = scenario.shows ?? []
    const state = scenario.state(scenario.now)
    const gate = await decideGate({
      shows,
      state: structuredClone(state),
      now: new Date(scenario.now),
      fetchRedditFeed: newPostFeed,
      jobs: stubbedJobs,
    })

    assert.deepEqual(gate.dueJobs, scenario.due)
    assert.equal(gate.reasons.length, scenario.due.length)
    assert.deepEqual(await ranByCheck(shows, state, scenario.now), scenario.due)
  })
}

test('force runs Plan to watch, ranking posts and the karma ranking outside its slot, and no other job', async () => {
  // Sunday 20:05 Eastern: the karma ranking is unsent, between poll slots.
  const now = '2026-11-23T01:05:00.000Z'
  const state = {
    ...quietState(now),
    meta: { ...quietState(now).meta, karmaRanking: undefined },
  }
  assert.deepEqual(await ranByCheck([], state, now), [])
  assert.deepEqual(await ranByCheck([], state, now, true), [
    'Plan to watch',
    'Karma ranking',
    'Ranking posts',
  ])
})

test('piggyback jobs never make the gate run, and run on every check run', async () => {
  const now = '2026-10-22T12:00:00.000Z'
  const ran: string[] = []
  const jobs = JOBS.map((job) => ({
    ...job,
    run: async () => {
      ran.push(job.name)
      return { changed: false, reasons: [] }
    },
  })) as Job[]

  const gate = await decideGate({
    shows: [],
    state: quietState(now),
    now: new Date(now),
    jobs,
  })
  assert.equal(gate.shouldCheck, false)

  await runJobs(
    {
      shows: [],
      state: quietState(now),
      now: new Date(now),
      force: false,
      alerts: createAlertRecorder(),
      dryRun: true,
      calendar: {},
      platforms: { shows: {} },
    },
    jobs
  )
  assert.deepEqual(ran, [
    'MAL status',
    'MAL scores',
    'Watching dashboard',
    'Google Calendar',
  ])
})
