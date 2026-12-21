import type { UserFeedSource } from '../shared/reddit-feeds.ts'
import type { KarmaRankingWeek } from '../shared/karma-ranking.ts'
import type {
  AnnouncedBreak,
  PlanToWatchAlertReason,
  ReturnAnnouncement,
  Show,
} from '../shared/types.ts'
import { discordAlerts, type DiscordConfig } from './discord.ts'
import type { KarmaRankingEntry } from './karma-ranking.ts'
import type {
  MalAnimeDetails,
  MalAnimeSummary,
  MalPlanToWatchEntry,
  MalRelatedAnime,
} from './mal.ts'
import type { EpisodeSnapshot, TimingStatus } from './types.ts'

/** Extras for a drop alert, fetched only when the alert is delivered. */
interface DropAlertExtras {
  discussionUrl?: string | null
  malDetails?: MalAnimeDetails | null
}

/** Something that happened, for the checker to tell you about. */
export type Alert =
  | {
      kind: 'drop'
      show: Show
      latestSnapshot: EpisodeSnapshot
      episodeNumber: number
      timingStatus: TimingStatus
      expectedDropAt: string
      actualDropAt?: string | null
      loadExtras?: () => Promise<DropAlertExtras>
    }
  | {
      kind: 'still-waiting'
      show: Show
      episodeNumber: number
      expectedDropAt: string
      /** AniList's broadcast time when the episode already aired in Japan. */
      airedAt?: string | null
      /** A pending announced break for this episode; wins over provider lag. */
      announcedBreak?: AnnouncedBreak | null
    }
  | {
      kind: 'announced-break'
      show: Show
      episodeNumber: number
      newDate: string | null
      sourceUrl: string | null
    }
  | {
      kind: 'return-announcement'
      show: Show
      announcement: ReturnAnnouncement
    }
  | {
      kind: 'mal-score'
      show: Show
      previousScore: number
      newScore: number
      direction: 'pickup' | 'drop'
      coverUrl?: string | null
      note?: string | null
    }
  | {
      kind: 'mal-status'
      status: 'down' | 'up'
      downSince: string
      now?: Date
    }
  | {
      kind: 'mal-rate-limit'
      httpStatus: number
      checked: number
      total: number
    }
  | {
      kind: 'plan-to-watch'
      entry: MalPlanToWatchEntry
      reason: PlanToWatchAlertReason
    }
  | {
      kind: 'related-anime'
      source: { malId: number; title: string }
      related: MalRelatedAnime
      summary?: MalAnimeSummary | null
    }
  | {
      kind: 'feed-post'
      source: UserFeedSource
      post: { title: string; href: string; subreddit: string | null }
      /** A ranking post's ranking chart, shown as the embed image. */
      chartUrl?: string | null
      /** r/anime search for the post's discussion thread. */
      discussionUrl?: string | null
    }
  | { kind: 'feed-error'; source: UserFeedSource; status: number }
  | {
      kind: 'karma-ranking'
      week: Pick<KarmaRankingWeek, 'weekEnding'>
      entries: KarmaRankingEntry[]
    }
  | { kind: 'provider-login'; provider: 'netflix' | 'disney' }

/**
 * `skipped` means nothing went out (a dry run, or Discord isn't configured).
 * Callers treat both outcomes as handled: a skipped alert is never resent.
 */
export type AlertOutcome = 'sent' | 'skipped'

/** Every alert the checker sends goes through here. */
export interface Alerts {
  send(alert: Alert): Promise<AlertOutcome>
}

function showName(show: Show): string {
  return show.title || show.id
}

/** One line naming the alert, for logs. */
export function describeAlert(alert: Alert): string {
  switch (alert.kind) {
    case 'drop':
      return `drop alert for ${showName(alert.show)} ep ${alert.episodeNumber}`
    case 'still-waiting':
      return `still-waiting alert for ${showName(alert.show)} ep ${alert.episodeNumber}`
    case 'announced-break':
      return `announced break alert for ${showName(alert.show)} ep ${alert.episodeNumber}`
    case 'return-announcement':
      return `return announcement alert for ${showName(alert.show)}`
    case 'mal-score':
      return `MAL score ${alert.direction} alert for ${showName(alert.show)}`
    case 'mal-status':
      return `MAL ${alert.status} alert`
    case 'mal-rate-limit':
      return 'MAL rate limit alert'
    case 'plan-to-watch':
      return `plan-to-watch ${alert.reason} alert for ${alert.entry.title}`
    case 'related-anime':
      return `related anime alert for ${alert.related.title}`
    case 'feed-post':
      return `feed post alert: ${alert.post.title}`
    case 'feed-error':
      return `feed error alert (HTTP ${alert.status})`
    case 'karma-ranking':
      return `karma ranking for the week ending ${alert.week.weekEnding} (${alert.entries.length} rows)`
    case 'provider-login':
      return alert.provider === 'netflix'
        ? 'Netflix cookie refresh alert'
        : 'Disney+ refresh token alert'
  }
}

/** Logs each alert instead of sending it. */
export function dryRunAlerts(): Alerts {
  return {
    async send(alert) {
      console.log(`  Would send ${describeAlert(alert)}`)
      return 'skipped'
    },
  }
}

/** Keeps every alert in `sent`, in order, for tests. */
export function createAlertRecorder(): Alerts & { sent: Alert[] } {
  const sent: Alert[] = []
  return {
    sent,
    async send(alert) {
      if (alert.kind === 'drop') await alert.loadExtras?.()
      sent.push(alert)
      return 'sent'
    },
  }
}

function discordConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): DiscordConfig {
  return {
    botToken: env.DISCORD_BOT_TOKEN,
    channelId: env.DISCORD_CHANNEL_ID,
    webhookUrl: env.DISCORD_WEBHOOK_URL,
  }
}

/** The run's Alerts: Discord, or the dry-run logger. */
export function createAlerts({
  dryRun,
  discord = discordConfigFromEnv(),
}: {
  dryRun: boolean
  discord?: DiscordConfig
}): Alerts {
  return dryRun ? dryRunAlerts() : discordAlerts(discord)
}
