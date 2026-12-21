// Cheap Actions gate: decides whether the full check needs to run this cron
// tick. Runs on plain Node with no `pnpm install` (ADR 0002), so everything it
// imports must stay free of npm dependencies.
import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findDueJobs, JOBS, type Job } from './jobs.ts'
import type { FetchFeed } from './reddit-feeds.ts'
import { planShowLookup } from './show-decision.ts'
import type { DropWindowMode } from '../shared/schedule.ts'
import type { Show, StateFile } from '../shared/types.ts'
import { fetchUserFeed } from './site-feed.ts'

interface GateDecision {
  /** Run the full check (`should_check`). */
  shouldCheck: boolean
  /** The due jobs, by name; the check runs exactly these. */
  dueJobs: string[]
  /** Human-readable reasons, for the job log. */
  reasons: string[]
}

export async function decideGate({
  shows,
  state,
  now,
  fetchRedditFeed = fetchUserFeed,
  jobs = JOBS,
}: {
  shows: Show[]
  state: StateFile
  now: Date
  fetchRedditFeed?: FetchFeed
  jobs?: Job[]
}): Promise<GateDecision> {
  const reasons: string[] = []

  // The same per-show plan the check uses to decide on a provider lookup.
  const dropWindowModes = new Set<DropWindowMode>()
  for (const show of shows) {
    const plan = planShowLookup({
      show,
      previousState: state.shows[show.id] ?? null,
      now,
      force: false,
    })
    if (plan.kind === 'look_up' && plan.mode) {
      dropWindowModes.add(plan.mode)
    }
  }
  if (dropWindowModes.size > 0) {
    const modeLabel = [...dropWindowModes]
      .map((mode) => (mode === 'drop_window' ? 'drop window' : 'late slot'))
      .join(' + ')
    reasons.push(`At least one show is in its ${modeLabel}.`)
  }

  const dueJobs = await findDueJobs(
    { shows, state, now, force: false, fetchFeed: fetchRedditFeed },
    jobs
  )
  reasons.push(...dueJobs.map((job) => job.reason))

  return {
    shouldCheck: dropWindowModes.size > 0 || dueJobs.length > 0,
    dueJobs: dueJobs.map((job) => job.name),
    reasons,
  }
}

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

async function main(): Promise<void> {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const showsFile = readJson<{ shows?: Show[] }>(
    process.env.SHOWS_PATH ?? resolve(root, 'shows.json'),
    { shows: [] }
  )
  const stateFile = readJson<Partial<StateFile>>(
    process.env.STATE_PATH ?? resolve(root, 'state.json'),
    {}
  )

  const decision = await decideGate({
    shows: showsFile.shows ?? [],
    state: { ...stateFile, shows: stateFile.shows ?? {} },
    now: new Date(),
  })

  const outputFile = process.env.GITHUB_OUTPUT
  if (outputFile) {
    appendFileSync(outputFile, `should_check=${decision.shouldCheck}\n`)
  }

  if (decision.shouldCheck) {
    for (const reason of decision.reasons) {
      console.log(reason)
    }
  } else {
    console.log(
      'No show in its drop window or late slot, and no job due; skipping full check.'
    )
  }
}

if (import.meta.main) {
  await main()
}
