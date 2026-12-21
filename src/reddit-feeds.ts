import type { Alerts } from './alerts.ts'
import { fetchRankingChartUrl, fetchUserFeed } from './site-feed.ts'
import { buildRankingDiscussionSearchUrl } from '../shared/reddit.ts'
import {
  REDDIT_USER_FEEDS,
  feedSourceLabel,
  getRedditFeedWindowStart,
  isRedditFeedDue,
  isRedditFeedPollSlot,
  matchesRedditFeedTitle,
  shouldSendFeedErrorAlert,
  type RedditUserFeedConfig,
  type RedditUserFeedState,
  type UserFeedSource,
} from '../shared/reddit-feeds.ts'
import type { StateFile } from '../shared/types.ts'
import type { RedditUserFetchResult } from './reddit.ts'

export type FetchFeed = (
  source: UserFeedSource
) => Promise<RedditUserFetchResult>

/** A feed to read this run, with its posts when the due rule already fetched them. */
export interface PlannedFeed {
  feed: RedditUserFeedConfig
  result?: RedditUserFetchResult
}

/**
 * Due rule for the ranking-post check: the feeds to read, or null when no
 * feed is worth a run. A feed is read when it has no baseline yet, or when
 * it is in its posting window on a 15-minute poll slot. The run is worth it
 * when a feed has no baseline, a new matching post, or a failure stale enough
 * for the feed error alert; to tell, this fetches feeds until one is. Force
 * reads every feed.
 */
export async function planRankingPostCheck({
  state,
  now,
  force,
  fetchFeed = fetchUserFeed,
}: {
  state: StateFile
  now: Date
  force: boolean
  fetchFeed?: FetchFeed
}): Promise<PlannedFeed[] | null> {
  if (force) {
    return REDDIT_USER_FEEDS.map((feed) => ({ feed }))
  }

  const feedStates = state.meta?.redditUserFeeds ?? {}
  const planned: PlannedFeed[] = []
  let worthIt = false

  for (const feed of REDDIT_USER_FEEDS) {
    const feedState = feedStates[feed.id]
    if (!feedState) {
      // No baseline yet; the run records one.
      planned.push({ feed })
      worthIt = true
      continue
    }
    if (!isRedditFeedDue(feed, feedState, now) || !isRedditFeedPollSlot(now)) {
      continue
    }
    if (worthIt) {
      planned.push({ feed })
      continue
    }

    const result = await fetchFeed(feed.source)
    planned.push({ feed, result })
    if (!result.ok) {
      // Only worth a run when the feed error alert would go out.
      worthIt = shouldSendFeedErrorAlert(
        feedState,
        now,
        getRedditFeedWindowStart(feed, now)
      )
      if (worthIt) {
        console.log(
          `Feed ${feedSourceLabel(feed.source)} fetch failed; last success is stale`
        )
      }
      continue
    }
    const seen = new Set(feedState.seenPostIds ?? [])
    worthIt = result.posts.some(
      (post) => matchesRedditFeedTitle(feed, post.title) && !seen.has(post.id)
    )
  }

  return worthIt ? planned : null
}

const SEEN_POST_IDS_LIMIT = 50
const CHECKED_AT_BUMP_MS = 60 * 60 * 1000

interface RedditUserPost {
  id: string
  title: string
  href: string
  published: string | null
  subreddit: string | null
}

function sortPostsOldestFirst(posts: RedditUserPost[]): RedditUserPost[] {
  return [...posts].sort((a, b) => {
    const aMs = a.published ? new Date(a.published).getTime() : 0
    const bMs = b.published ? new Date(b.published).getTime() : 0
    if (aMs !== bMs) {
      return aMs - bMs
    }
    return a.id.localeCompare(b.id)
  })
}

function getNewestPublished(
  posts: RedditUserPost[],
  fallback?: string
): string | undefined {
  const times = posts
    .map((post) => post.published ?? fallback)
    .filter((value): value is string => Boolean(value))
    .map((value) => new Date(value).toISOString())
    .sort()
  return times.at(-1)
}

function latestIso(...values: (string | undefined)[]): string | undefined {
  return values
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1)
}

function trimSeenPostIds(ids: string[], feedOrderIds: string[]): string[] {
  const ordered = feedOrderIds.filter((id) => ids.includes(id))
  const extras = ids.filter((id) => !ordered.includes(id))
  const combined = [...ordered, ...extras]
  return combined.slice(-SEEN_POST_IDS_LIMIT)
}

/** Persist feed error state without bumping lastErrorAt on every failed poll. */
export function applyRedditFeedFetchFailure(
  feedState: RedditUserFeedState,
  checkedAt: string,
  errorAlertSentAt?: string
): { state: RedditUserFeedState; changed: true } | null {
  const isFirstFailure = !feedState.lastErrorAt

  if (isFirstFailure) {
    const state: RedditUserFeedState = {
      seenPostIds: feedState.seenPostIds,
      checkedAt: feedState.checkedAt,
      lastErrorAt: checkedAt,
    }
    if (feedState.lastPostPublishedAt) {
      state.lastPostPublishedAt = feedState.lastPostPublishedAt
    }
    if (errorAlertSentAt) {
      state.errorAlertSentAt = errorAlertSentAt
    } else if (feedState.errorAlertSentAt) {
      state.errorAlertSentAt = feedState.errorAlertSentAt
    }
    return { state, changed: true }
  }

  if (errorAlertSentAt && errorAlertSentAt !== feedState.errorAlertSentAt) {
    return {
      state: {
        ...feedState,
        errorAlertSentAt,
      },
      changed: true,
    }
  }

  return null
}

export async function syncRedditUserFeeds({
  state,
  alerts,
  feeds,
  now = new Date(),
  dryRun = false,
  fetchFeed = fetchUserFeed,
}: {
  state: StateFile
  alerts: Alerts
  /** The feeds to read, from `planRankingPostCheck`. */
  feeds: PlannedFeed[]
  now?: Date
  /** Leaves state untouched; the alerts themselves are only logged. */
  dryRun?: boolean
  fetchFeed?: FetchFeed
}): Promise<{ changed: boolean; reasons: string[] }> {
  const reasons: string[] = []
  let changed = false
  const checkedAt = now.toISOString()
  const previousFeeds = state.meta?.redditUserFeeds ?? {}
  // Drop state for feeds that are no longer watched (or were renamed).
  const configuredIds = new Set(REDDIT_USER_FEEDS.map((feed) => feed.id))
  const nextFeeds = Object.fromEntries(
    Object.entries(previousFeeds).filter(([id]) => configuredIds.has(id))
  )
  if (Object.keys(nextFeeds).length !== Object.keys(previousFeeds).length) {
    changed = true
  }

  for (const planned of feeds) {
    const { feed } = planned
    const feedState = nextFeeds[feed.id]
    const label = feedSourceLabel(feed.source)
    const reasonKind = feed.source.kind === 'reddit' ? 'reddit' : 'site'

    console.log(`Checking Reddit feed ${label}...`)

    const result = planned.result ?? (await fetchFeed(feed.source))

    if (!result.ok) {
      if (!feedState) {
        console.warn(
          `  Reddit fetch failed (${result.status}); no baseline yet for ${label}`
        )
        continue
      }

      const shouldAlert = shouldSendFeedErrorAlert(
        feedState,
        now,
        getRedditFeedWindowStart(feed, now)
      )
      let errorAlertSentAt = feedState.errorAlertSentAt

      if (shouldAlert) {
        await alerts.send({
          kind: 'feed-error',
          source: feed.source,
          status: result.status,
        })
        errorAlertSentAt = checkedAt
        reasons.push(`${reasonKind} feed error ${label}`)
      }

      const failureUpdate = applyRedditFeedFetchFailure(
        feedState,
        checkedAt,
        errorAlertSentAt
      )
      if (failureUpdate) {
        nextFeeds[feed.id] = failureUpdate.state
        changed = true
      }
      continue
    }

    const posts = result.posts
    const matching = posts.filter((post) =>
      matchesRedditFeedTitle(feed, post.title)
    )
    const seenSet = new Set(feedState?.seenPostIds ?? [])
    const isFirstRun = !feedState

    if (isFirstRun) {
      const baselineIds = matching.map((post) => post.id)
      nextFeeds[feed.id] = {
        seenPostIds: trimSeenPostIds(baselineIds, baselineIds),
        checkedAt,
      }
      const newestPublished = getNewestPublished(matching)
      if (newestPublished) {
        nextFeeds[feed.id].lastPostPublishedAt = newestPublished
      }
      changed = true
      reasons.push(`${reasonKind} feed baseline ${label}`)
      console.log(
        `  Baseline set (${baselineIds.length} matching posts); no alerts on first run`
      )
      continue
    }

    const newPosts = sortPostsOldestFirst(
      matching.filter((post) => !seenSet.has(post.id))
    )

    const prevCheckedAt = feedState.checkedAt
    const shouldBumpCheckedAt =
      !prevCheckedAt ||
      now.getTime() - new Date(prevCheckedAt).getTime() > CHECKED_AT_BUMP_MS

    if (newPosts.length === 0) {
      nextFeeds[feed.id] = {
        seenPostIds: feedState.seenPostIds,
        checkedAt: shouldBumpCheckedAt ? checkedAt : prevCheckedAt,
      }
      const lastPostPublishedAt = latestIso(
        getNewestPublished(matching),
        feedState.lastPostPublishedAt
      )
      if (lastPostPublishedAt) {
        nextFeeds[feed.id].lastPostPublishedAt = lastPostPublishedAt
      }
      if (
        feedState.errorAlertSentAt ||
        feedState.lastErrorAt ||
        shouldBumpCheckedAt ||
        lastPostPublishedAt !== feedState.lastPostPublishedAt
      ) {
        changed = true
      }
      console.log('  No new matching posts')
      continue
    }

    const notifiedIds: string[] = []

    for (const post of newPosts) {
      const source = feed.source
      await alerts.send({
        kind: 'feed-post',
        source,
        post,
        // Site ranking posts get their ranking chart and a Reddit search,
        // since the checker can't read Reddit itself.
        ...(source.kind === 'rss'
          ? {
              chartUrl: await fetchRankingChartUrl(post.href),
              discussionUrl: buildRankingDiscussionSearchUrl(
                source.name,
                post.title
              ),
            }
          : {}),
      })

      notifiedIds.push(post.id)
      reasons.push(`${reasonKind} post ${label}: ${post.title}`)
    }

    const feedOrderIds = matching.map((post) => post.id)
    const mergedSeen = trimSeenPostIds(
      [...feedState.seenPostIds, ...notifiedIds],
      feedOrderIds
    )

    nextFeeds[feed.id] = {
      seenPostIds: mergedSeen,
      checkedAt: checkedAt,
    }
    const notifiedPosts = newPosts.filter((post) =>
      notifiedIds.includes(post.id)
    )
    const lastPostPublishedAt = latestIso(
      getNewestPublished(notifiedPosts, checkedAt),
      feedState.lastPostPublishedAt
    )
    if (lastPostPublishedAt) {
      nextFeeds[feed.id].lastPostPublishedAt = lastPostPublishedAt
    }
    changed = true
  }

  if (!dryRun && changed) {
    state.meta = {
      ...state.meta,
      redditUserFeeds: nextFeeds,
    }
  }

  return { changed: dryRun ? false : changed, reasons }
}
